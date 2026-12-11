// No clock decides an agent is stuck: a quiet run stays open. The stale sweep never fails one for silence.
// A repeating run still open when its next slot comes due is closed and that slot fires on the same tick.
// A run whose agent is live when its next slot comes due is left alone.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
const box = await import('./helpers/missed-runs-box.js');
const { cleanupStaleRuns } = await import('../runner.js');
const { activeRuns } = await import('../../agent/shared-state.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

// SQLite stamps its rows with the real clock, so the fake clock starts at the real minute.
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (m: number): string => new Date(T0 + m * 60_000).toISOString();

const runs = (id: string) => box.db().prepare(
  "SELECT sequence, state FROM work WHERE kind = 'occurrence' AND parent_id = ? ORDER BY sequence",
).all(id) as Array<{ sequence: number; state: string }>;

describe('a quiet run is never failed by the clock', () => {
  it('a reminder run that went quiet hours ago is still open after the sweeps', async () => {
    box.at(at(0));
    const made = await box.call('work_open', { kind: 'reminder', what: 'water the plants', when: at(5) });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    box.at(at(5.5));
    await box.checkScheduledTasks();
    box.at(at(125));
    cleanupStaleRuns();
    await box.checkScheduledTasks();
    expect(runs(id)).toEqual([{ sequence: 1, state: 'open' }]);
  });

  it('a repeating run still open when its next slot comes due is closed, and that slot fires', async () => {
    box.at(at(1440));
    const id = await box.daily('Send the plant report', at(1445));
    box.at(at(1445.5));
    await box.checkScheduledTasks();
    // The helper's daily has run once before (attempts = 1), so its runs are numbered from 2.
    expect(runs(id)).toEqual([{ sequence: 2, state: 'open' }]);
    box.at(at(2885.5));
    await box.checkScheduledTasks();
    expect(runs(id).map((r) => r.sequence)).toEqual([2, 3]);
    expect(runs(id)[0].state).not.toBe('open');
  });

  it('a repeating run whose agent is live when its next slot comes due is left alone', async () => {
    box.at(at(2880));
    const id = await box.daily('Write the book chapter', at(2885));
    box.at(at(2885.5));
    await box.checkScheduledTasks();
    box.at(at(4325.5));
    activeRuns.add(box.MAIN);
    try {
      await box.checkScheduledTasks();
    } finally {
      activeRuns.delete(box.MAIN);
    }
    expect(runs(id)).toEqual([{ sequence: 2, state: 'open' }]);
  });

  it('a repeating run still open when its LAST slot comes due is closed, and that last slot fires', async () => {
    box.at(at(4320));
    const id = await box.daily('Send the last report', at(4325));
    box.at(at(4325.5));
    await box.checkScheduledTasks();
    // The next day's slot becomes the schedule's last: the end is that instant, so no slot follows it.
    box.db().prepare('UPDATE work SET repeat_end_type = ?, repeat_end_value = ? WHERE id = ?').run('on_date', at(5765), id);
    box.at(at(5765.5));
    await box.checkScheduledTasks();
    expect(runs(id).map((r) => r.sequence)).toEqual([2, 3]);
    const notices = box.db().prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE content LIKE '%failed on its final attempt%'",
    ).get() as { n: number };
    expect(notices.n).toBe(0);
  });
});
