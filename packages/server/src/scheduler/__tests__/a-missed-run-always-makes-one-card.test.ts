// Every missed-run decision tells the owner on one card per task: which task, how many runs, why and what the
// engine did, in his own time. The card counts every miss since the routine last ran well; a miss after he has
// seen or closed the card tells him again.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { onTaskRunComplete } = await import('../runner.js');
const { servedOwnerNotices } = await import('../../healer/owner-notice-kinds.js');
const { dismissOwnerNotice } = await import('../../healer/owner-notices.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('a missed run always makes one card', () => {
  it('a catch-up makes one card; the count runs from the last good run, and a seen card is told again', async () => {
    box.at('2026-03-02T12:00:00Z');
    const id = await box.daily('Checkup, missed 3 times last year', '2026-03-02T22:00:00Z');

    box.at('2026-03-09T08:00:00Z');
    await box.checkScheduledTasks();
    expect(box.cardsOf(id)).toEqual([
      '"Checkup, missed 3 times last year" missed 7 scheduled runs because the Dojo was not running. '
      + 'The Dojo ran the one due Mar 8, 2026, 10:00 PM UTC+00:00 now to catch up and skipped any older ones.',
    ]);

    await onTaskRunComplete(id, 'complete', 'the brief was sent');
    box.at('2026-03-12T08:00:00Z');
    await box.checkScheduledTasks();
    expect(box.cardsOf(id)).toHaveLength(1);
    expect(box.cardsOf(id)[0]).toMatch(/^"Checkup, missed 3 times last year" missed 3 scheduled runs/);

    servedOwnerNotices();
    await onTaskRunComplete(id, 'complete', 'the brief was sent');
    box.at('2026-03-14T08:00:00Z');
    await box.checkScheduledTasks();
    expect(box.cardsOf(id)).toHaveLength(1);
    expect(box.cardsOf(id)[0]).toMatch(/^"Checkup, missed 3 times last year" missed 2 scheduled runs/);
  });

  it('a second outage a millisecond after the card was told counts both batches', async () => {
    box.at('2026-04-02T12:00:00Z');
    const id = await box.daily('Digest', '2026-04-02T22:00:00Z');
    box.at('2026-04-09T08:00:00Z');
    const frozen = Date.now.bind(Date);
    let ticks = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => frozen() + ticks++);
    await box.checkScheduledTasks();
    clock.mockRestore();
    box.at('2026-04-12T08:00:00Z');
    await box.checkScheduledTasks();
    expect(box.cardsOf(id)[0]).toMatch(/^"Digest" missed 10 scheduled runs/);
  });

  it('a miss after a seen card with no good run between counts both batches on one card', async () => {
    box.at('2026-05-02T12:00:00Z');
    const id = await box.daily('Summary', '2026-05-02T22:00:00Z');
    box.at('2026-05-09T08:00:00Z');
    await box.checkScheduledTasks();
    servedOwnerNotices();
    box.at('2026-05-12T08:00:00Z');
    await box.checkScheduledTasks();
    expect(box.cardsOf(id)).toHaveLength(1);
    expect(box.cardsOf(id)[0]).toMatch(/^"Summary" missed 10 scheduled runs/);
  });

  it('a miss after a closed card with no good run between still makes one card', async () => {
    box.at('2026-06-02T12:00:00Z');
    const id = await box.daily('Report', '2026-06-02T22:00:00Z');
    box.at('2026-06-09T08:00:00Z');
    await box.checkScheduledTasks();
    dismissOwnerNotice(`missedruns:${id}`);
    box.at('2026-06-12T08:00:00Z');
    await box.checkScheduledTasks();
    expect(box.cardsOf(id)).toHaveLength(1);
    expect(box.cardsOf(id)[0]).toMatch(/^"Report" missed 10 scheduled runs/);
  });

  it('a completed run between two misses resets the count to the second batch', async () => {
    box.at('2026-07-02T12:00:00Z');
    const id = await box.daily('Check', '2026-07-02T22:00:00Z');
    box.at('2026-07-09T08:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'complete', 'sent');
    box.at('2026-07-12T08:00:00Z');
    await box.checkScheduledTasks();
    expect(box.cardsOf(id)[0]).toMatch(/^"Check" missed 3 scheduled runs/);
  });

  it('runs with none recent enough are skipped, on a card that names the next run', async () => {
    box.at('2026-03-05T12:00:00Z');
    const id = await box.daily('Workday brief', '2026-03-06T07:00:00Z');
    box.db().prepare("UPDATE work SET repeat_unit = 'weekdays' WHERE id = ?").run(id);

    box.at('2026-03-09T06:00:00Z');   // Monday before seven: Friday's run is three days old
    await box.checkScheduledTasks();

    expect(box.runsOf(id)).toBe(0);
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-09T07:00:00Z'));
    expect(box.cardsOf(id)).toEqual([
      '"Workday brief" missed 1 scheduled run because the Dojo was not running. '
      + 'None was recent enough to run, so they were skipped. The next run is Mar 9, 2026, 07:00 AM UTC+00:00.',
    ]);
  });
});
