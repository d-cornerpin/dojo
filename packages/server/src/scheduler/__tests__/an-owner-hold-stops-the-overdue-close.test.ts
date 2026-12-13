// A repeating run the owner blocked stays open when its next slot comes due, and that slot does not fire.
// With no hold, the open run is closed and the next run opens.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
const box = await import('./helpers/missed-runs-box.js');
const { setHold } = await import('../../work/done/hold.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

// SQLite stamps its rows with the real clock, so the fake clock starts at the real minute.
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (m: number): string => new Date(T0 + m * 60_000).toISOString();

const runs = (id: string) => box.db().prepare(
  "SELECT sequence, state FROM work WHERE kind = 'occurrence' AND parent_id = ? ORDER BY sequence",
).all(id) as Array<{ sequence: number; state: string }>;

describe('an owner hold stops the overdue close', () => {
  it('a run the owner blocked stays open when its next slot comes due', async () => {
    box.at(at(0));
    const id = await box.daily('Send the blocked report', at(5));
    box.at(at(5.5));
    await box.checkScheduledTasks();
    expect(runs(id)).toEqual([{ sequence: 2, state: 'open' }]);
    expect(setHold(id, 'blocked', 'waiting for the new figures', 'owner').ok).toBe(true);
    box.at(at(1445.5));
    await box.checkScheduledTasks();
    expect(runs(id)).toEqual([{ sequence: 2, state: 'open' }]);
  });

  it('with no hold the open run is closed and the next run opens', async () => {
    box.at(at(1440));
    const id = await box.daily('Send the open report', at(1445));
    box.at(at(1445.5));
    await box.checkScheduledTasks();
    box.at(at(2885.5));
    await box.checkScheduledTasks();
    expect(runs(id).map((r) => r.sequence)).toEqual([2, 3]);
    expect(runs(id)[0].state).not.toBe('open');
  });
});
