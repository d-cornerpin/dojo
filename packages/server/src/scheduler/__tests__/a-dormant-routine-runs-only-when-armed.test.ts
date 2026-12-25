// A task opened with a words watch is dormant: it waits with no fire time, so the clock never runs it.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { trackerCreateTask } = await import('../../tracker/tools.js');
const { armNow } = await import('../watch.js');
const { watchChainSettled, onTaskRunComplete, cleanupStaleRuns } = await import('../runner.js');
const { activeRuns } = await import('../../agent/shared-state.js');
const { getTask } = await import('../../tracker/schema.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const rowOf = (id: string) => box.db().prepare(
  "SELECT watch_json, next_run_at, schedule_status, repeat_end_type, repeat_end_value, state FROM work WHERE id = ?",
).get(id) as Record<string, unknown>;
const wordsTask = async (title: string, extra: Record<string, unknown> = {}): Promise<string> => {
  const made = await box.call('work_open', { kind: 'task', title, goal: 'act when the landlord writes', watch: { kind: 'words', words: ['landlord'] }, ...extra });
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};
const tick = async (): Promise<void> => { await box.checkScheduledTasks(); await watchChainSettled(); };
const workRows = (): number => (box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n;

describe('a dormant routine runs only when armed', () => {
  it('a words watch makes a task that waits with no fire time, once, and the clock never fires it', async () => {
    box.at('2026-03-02T12:00:00Z');
    const made = await trackerCreateTask(box.MAIN, { title: 'Landlord mail', goal: 'tell me when the landlord writes', watch: { kind: 'words', words: ['landlord'] } });
    const id = /task_id=([\w-]+)/.exec(made)![1]!;
    expect(made).toContain('Waits for a message with: landlord');
    expect(rowOf(id)).toMatchObject({ next_run_at: null, schedule_status: 'waiting', repeat_end_type: 'after_count', repeat_end_value: '1', state: 'open' });
    expect(JSON.parse(rowOf(id).watch_json as string)).toEqual({ kind: 'words', words: ['landlord'] });

    box.at('2026-03-03T12:00:00Z');
    await box.checkScheduledTasks();
    expect(box.runsOf(id)).toBe(0);
  });

  it('the agent passes a watch through work_open', async () => {
    const made = await box.call('work_open', { kind: 'task', title: 'Deposit', goal: 'remind about the deposit', watch: { kind: 'words', words: ['landlord'] } });
    expect(made.isError, made.content).toBeFalsy();
    expect(made.content).toContain('Waits for a message with: landlord');
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    expect(rowOf(id).watch_json).not.toBeNull();
  });

  it('an unknown watch kind saves nothing', async () => {
    const before = workRows();
    const made = await trackerCreateTask(box.MAIN, { title: 'Odd', goal: 'x', watch: { kind: 'rss' } });
    expect(made).toBe('Error: watch.kind must be one of page, command, words, calendar, no_reply. Nothing was saved.');
    expect(workRows()).toBe(before);
  });

  it('an armed dormant task fires one run on the next tick, carrying what set it off', async () => {
    const id = await wordsTask('Armed once');
    expect(armNow(id, 'It came up')).toBe(true);
    await tick();
    expect(box.runsOf(id)).toBe(1);
    expect(box.triggers().at(-1)).toContain('It came up');
  });

  it('armed ten times before the tick, it is armed once and runs once', async () => {
    const id = await wordsTask('Armed ten times');
    const armed = Array.from({ length: 10 }, () => armNow(id, 'again'));
    expect(armed.filter(Boolean)).toHaveLength(1);
    await tick();
    expect(box.runsOf(id)).toBe(1);
  });

  it('is not checked while its holder is in a turn, and fires on the next tick after', async () => {
    const id = await wordsTask('Holder busy');
    armNow(id, 'while busy');
    activeRuns.add(box.MAIN);
    try {
      await tick();
      expect(box.runsOf(id)).toBe(0);
    } finally { activeRuns.delete(box.MAIN); }
    await tick();
    expect(box.runsOf(id)).toBe(1);
  });

  const fired = async (id: string): Promise<void> => { armNow(id, 'the landlord wrote'); await tick(); };

  it('a one-time watch completes after its run', async () => {
    const id = await wordsTask('Once only');
    await fired(id);
    await onTaskRunComplete(id, 'complete', 'done');
    expect(rowOf(id).schedule_status).toBe('completed');
  });

  it('an every-time watch waits again with no fire time, and runs again when armed', async () => {
    const id = await wordsTask('Every time', { repeat_end_type: 'never' });
    await fired(id);
    await onTaskRunComplete(id, 'complete', 'done');
    expect(rowOf(id)).toMatchObject({ schedule_status: 'waiting', next_run_at: null });
    await fired(id);
    expect(box.runsOf(id)).toBe(2);
  });

  it('a failed run of an every-time watch is not told as a final failure and is handed in as one run', async () => {
    const id = await wordsTask('Every time, failing', { repeat_end_type: 'never' });
    await fired(id);
    await onTaskRunComplete(id, 'failed', 'could not read the mail');
    const finalNotices = box.db().prepare("SELECT COUNT(*) AS n FROM messages WHERE origin_intent = 'schedule_run_failed_owner'").get() as { n: number };
    expect(finalNotices.n).toBe(0);
    const scope = box.db().prepare("SELECT json_extract(payload, '$.scope') AS scope FROM work_events WHERE work_id = ? AND kind = 'handed_in' ORDER BY id DESC LIMIT 1").get(id) as { scope: string };
    expect(scope.scope).toBe('run');
  });

  it('the stale-run repair leaves a dormant row without a fire time', async () => {
    const id = await wordsTask('Dormant repair', { repeat_end_type: 'never' });
    box.db().prepare("UPDATE work SET repeat_interval = 1, repeat_unit = 'days' WHERE id = ?").run(id);
    cleanupStaleRuns();
    expect(rowOf(id).next_run_at).toBeNull();
  });

  it('the task detail says what its watch waits for, and a plain task says nothing', async () => {
    const watched = await wordsTask('Shown watch');
    expect(getTask(watched)?.watch).toBe('Waits for a message with: landlord');
    const made = await box.call('work_open', { kind: 'task', title: 'Plain', goal: 'nothing to watch' });
    expect(getTask(/task_id=([\w-]+)/.exec(made.content)![1]!)?.watch).toBeNull();
  });
});
