// A watch with a run asked for (`watch_seen.pending`) starts one at its next check though nothing changed, and keeps
// what it last read.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled } = await import('../runner.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('a watch asked to run runs though nothing changed', () => {
  it('fires once with the words of the ask and keeps its baseline', async () => {
    box.at('2026-03-02T12:00:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Disk watch', goal: 'tell me when the disk fills', watch: { kind: 'command', script: 'echo same' },
      scheduled_start: '2026-03-02T12:00', repeat_interval: 10, repeat_unit: 'minutes', allow_duplicate: true,
    });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    const seen = (): { text?: string; pending?: string } => JSON.parse(
      (box.db().prepare('SELECT watch_seen FROM work WHERE id = ?').get(id) as { watch_seen: string }).watch_seen);
    const baseline = seen().text;

    box.at('2026-03-02T12:01:00Z');
    box.db().prepare("UPDATE work SET watch_seen = json_set(watch_seen, '$.pending', 'You were asked to run this now.'), next_run_at = ? WHERE id = ?")
      .run(Date.now(), id);
    await box.checkScheduledTasks();
    await watchChainSettled();

    expect(box.runsOf(id)).toBe(1);
    expect(box.triggers().at(-1)).toContain('You were asked to run this now.');
    expect(seen()).toMatchObject({ text: baseline });
    expect(seen().pending).toBeUndefined();
  });
});
