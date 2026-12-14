// A repeating run that delivered, or was handed in, and is still open when its next run comes due (the reaper had not
// closed it yet) is closed on what it did: done with its line, its hand-in decided. A run that did nothing still fails.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
const box = await import('./helpers/reminders-box.js');
const { at, db, turn, line, reminder, openRun, handIn, routineCards, decidedBy, checkScheduledTasks } = box;

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const runs = (task: string) => db().prepare(
  "SELECT id, state, result_delivery_id FROM work WHERE kind = 'occurrence' AND parent_id = ? ORDER BY sequence",
).all(task) as Array<{ id: string; state: string; result_delivery_id: string | null }>;
const taskState = (task: string): string => (db().prepare('SELECT state FROM work WHERE id = ?').get(task) as { state: string }).state;

describe('a delivered run is not failed when its next run comes due', () => {
  it('a run that delivered its line without a hand-in is closed done on that line', async () => {
    at('2026-03-02T07:38:00Z');
    const task = await reminder('Water the plants', '2026-03-02T07:53:00Z', 30);
    at('2026-03-02T07:53:25Z');
    await checkScheduledTasks();
    const first = openRun(task);
    let sent = '';
    await turn({ kind: 'occurrence', id: first }, () => { sent = line('Time to water the plants.', 'imessage'); });
    at('2026-03-02T08:23:25Z');
    await checkScheduledTasks();
    expect(runs(task)[0]).toEqual({ id: first, state: 'done', result_delivery_id: sent });
    expect(runs(task)[1]?.state).toBe('open');
    expect(routineCards()).toBe(0);
  });

  it('a run handed in during its turn is closed done, and its hand-in reaches its decision', async () => {
    at('2026-03-03T07:38:00Z');
    const task = await reminder('Call the shop', '2026-03-03T07:53:00Z', 30);
    at('2026-03-03T07:53:25Z');
    await checkScheduledTasks();
    const first = openRun(task);
    await turn({ kind: 'occurrence', id: first }, async () => {
      const sent = line('Time to call the shop.', 'imessage');
      expect((await handIn(task, sent)).isError).toBe(false);
    });
    at('2026-03-03T08:23:25Z');
    await checkScheduledTasks();
    await vi.dynamicImportSettled();
    expect(runs(task)[0]?.state).toBe('done');
    expect(runs(task)[1]?.state).toBe('open');
    expect(decidedBy(task) !== null || taskState(task) !== 'handed_in').toBe(true);
    await vi.dynamicImportSettled();
    expect(runs(task)[1]?.state).toBe('open');
    expect(db().prepare("SELECT 1 FROM work_events WHERE kind = 'floor_ghosted' AND work_id = ?").get(runs(task)[1]?.id)).toBeUndefined();
  });

  it('a run that delivered nothing and was not handed in is still closed as failed, and its next run opens', async () => {
    at('2026-03-04T07:38:00Z');
    const task = await reminder('Feed the cat', '2026-03-04T07:53:00Z', 30);
    at('2026-03-04T07:53:25Z');
    await checkScheduledTasks();
    await turn({ kind: 'occurrence', id: openRun(task) });
    at('2026-03-04T08:23:25Z');
    await checkScheduledTasks();
    expect(runs(task)[0]?.state).not.toBe('done');
    expect(runs(task)[1]?.state).toBe('open');
  });
});
