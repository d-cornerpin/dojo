// A run is held open while its agent is in a turn: `activeRuns` is the one fact that says so, and
// `runServedByOpenTurn` reads it, so a live worker's run is never closed out from under its turn.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');
const { runServedByOpenTurn } = await import('../occurrences.js');
const { activeRuns } = await import('../../agent/shared-state.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

// SQLite stamps its rows with the real clock, so the fake clock starts at the real minute.
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (m: number): string => new Date(T0 + m * 60_000).toISOString();

describe('a live agent holds its run open', () => {
  it('a real open run is served while its agent is in a turn, and unserved once the turn ends', async () => {
    box.at(at(0));
    const id = await box.daily('Write the morning report', at(5));
    box.at(at(5.5));
    await box.checkScheduledTasks();
    const run = box.db().prepare(
      "SELECT id FROM work WHERE kind = 'occurrence' AND parent_id = ? AND state = 'open'",
    ).get(id) as { id: string };

    // (a) The run's worker is in `activeRuns` with no turn context: the run is served.
    activeRuns.add(box.MAIN);
    try {
      expect(runServedByOpenTurn(run.id)).toBe(true);
    } finally {
      activeRuns.delete(box.MAIN);
    }

    // (b) The worker is out of `activeRuns` and has no turn context: nothing serves the run.
    expect(runServedByOpenTurn(run.id)).toBe(false);
  });
});
