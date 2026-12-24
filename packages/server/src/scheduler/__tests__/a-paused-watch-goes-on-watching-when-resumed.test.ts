// A watch paused and resumed, or given a new end, goes on watching: a words cue still waits for its words and a
// calendar watch is read again. Neither runs at once for no reason, and neither is closed.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled } = await import('../runner.js');

beforeAll(() => { box.openBox(); box.at('2026-03-02T12:00:00Z'); });
afterAll(() => box.closeBox());

const open = async (args: Record<string, unknown>): Promise<string> => {
  const made = await box.call('work_open', { allow_duplicate: true, ...args });
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};
const cue = (more: Record<string, unknown> = {}): Promise<string> =>
  open({ kind: 'reminder', what: 'Ask about the deposit', watch: { kind: 'words', words: ['deposit'] }, ...more });
const pauseAndResume = async (id: string): Promise<string> => {
  await box.call('work_schedule', { action: 'pause', task_id: id });
  return (await box.call('work_schedule', { action: 'resume', task_id: id })).content;
};
const schedule = (id: string) => box.db().prepare('SELECT schedule_status, is_paused, next_run_at FROM work WHERE id = ?').get(id);
const waitingForWords = { schedule_status: 'waiting', is_paused: 0, next_run_at: null };

describe('a paused watch goes on watching when resumed', () => {
  it('a one-time words cue waits for its words and does not run', async () => {
    const id = await cue();
    expect(await pauseAndResume(id)).toContain('It waits for its words to come up.');
    await box.checkScheduledTasks();
    await watchChainSettled();
    expect(schedule(id)).toEqual(waitingForWords);
    expect(box.runsOf(id)).toBe(0);
  });

  it('a standing words cue that has run before still waits for its words', async () => {
    const id = await cue({ repeat_end_type: 'never' });
    box.db().prepare('UPDATE work SET attempts = 1 WHERE id = ?').run(id);
    await pauseAndResume(id);
    expect(schedule(id)).toEqual(waitingForWords);
  });

  it('a words cue that came up while it was paused by hand runs on resume', async () => {
    const id = await cue();
    box.db().prepare("UPDATE work SET watch_seen = json_object('pending', 'It came up.', 'at', 1), next_run_at = ? WHERE id = ?").run(Date.now(), id);
    await pauseAndResume(id);
    expect(box.nextRunOf(id)).toBe(Date.now());
  });

  it('a words cue whose one run is spent stays ended', async () => {
    const id = await cue();
    box.db().prepare('UPDATE work SET attempts = 1 WHERE id = ?').run(id);
    expect(await pauseAndResume(id)).toContain('Next run: none');
    expect(schedule(id)).toMatchObject({ schedule_status: 'completed', is_paused: 1 });
  });

  it('a calendar watch that has run before is read again at once', async () => {
    const id = await open({ kind: 'task', title: 'Meeting prep', goal: 'notes are ready', watch: { kind: 'calendar', title: 'review', minutesBefore: 10 } });
    box.db().prepare('UPDATE work SET attempts = 1 WHERE id = ?').run(id);
    await pauseAndResume(id);
    expect(schedule(id)).toEqual({ schedule_status: 'waiting', is_paused: 0, next_run_at: Date.now() });
  });

  it('a words cue whose schedule is edited is not armed by the edit', async () => {
    const id = await cue();
    const out = await box.call('work_update', { action: 'edit', task_id: id, repeat_end_type: 'after_count', repeat_end_value: '3' });
    expect(out.isError, out.content).toBeFalsy();
    expect(schedule(id)).toEqual(waitingForWords);
  });
});
