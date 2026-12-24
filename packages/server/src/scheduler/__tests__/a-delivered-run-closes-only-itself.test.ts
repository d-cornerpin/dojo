// A run closed on its delivery is the run that delivered: while the sweep reads the task's measure, the next run
// of a repeating task opens, and that new run is left to its own turn.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
// Only the sweep's own count, the first taken, is held; any later caller of the measure returns at once.
let hold: Promise<void> | null = null;
vi.mock('../../agent/tools/cat/measure-door.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  remeasureTask: async () => { const held = hold; hold = null; await held; },
}));
const box = await import('./helpers/reminders-box.js');
const { at, db, turn, line, reminder, openRun, runState, checkScheduledTasks } = box;
const runner = await import('../runner.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const triggerSwept = (runId: string): number | null => (db().prepare(
  "SELECT swept_at FROM messages WHERE content LIKE '[SOURCE: SCHEDULER%' AND run_id = ?",
).get(runId) as { swept_at: number | null }).swept_at;
const attempts = (task: string): number => (db().prepare('SELECT attempts FROM work WHERE id = ?').get(task) as { attempts: number }).attempts;

describe('a delivered run closes only itself', () => {
  it('the next run opened while the count was read stays open, with its trigger unserved', async () => {
    at('2026-03-02T07:38:00Z');
    const task = await reminder('Water the plants', '2026-03-02T07:53:00Z', 30);
    at('2026-03-02T07:53:25Z');
    await checkScheduledTasks();
    const first = openRun(task);
    await turn({ kind: 'occurrence', id: first }, () => { line('Time to water the plants.', 'imessage'); });
    let release: () => void = () => {};
    hold = new Promise<void>((resolve) => { release = resolve; });
    const sweep = runner.closeRunsThatDelivered();
    at('2026-03-02T08:23:25Z');
    await checkScheduledTasks();
    const second = openRun(task);
    expect(second).not.toBe(first);
    expect(attempts(task)).toBe(1);
    release();
    await sweep;
    await vi.dynamicImportSettled();
    expect(runState(task).state).toBe('open');
    expect(attempts(task)).toBe(1);
    expect(triggerSwept(second)).toBeNull();
    expect(triggerSwept(first)).not.toBeNull();
  });
});
