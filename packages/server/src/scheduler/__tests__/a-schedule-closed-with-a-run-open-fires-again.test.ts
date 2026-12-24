// A schedule closed while a run was open, then given a new time on the dashboard, runs again: the skipped run
// counts, so the next one does not ask for its number.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { terminateLiveScheduleOnFallen } = await import('../runner.js');
const { trackerRouter } = await import('../../gateway/routes/tracker.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('a schedule closed with a run open fires again', () => {
  it('the next run fires after the owner sets a new time', async () => {
    box.at('2026-03-02T07:00:00Z');
    const id = await box.daily('Morning brief', '2026-03-02T08:00:00Z');
    box.at('2026-03-02T08:00:30Z');
    await box.checkScheduledTasks();
    expect(terminateLiveScheduleOnFallen(id).runsSkipped).toBe(1);

    const saved = await trackerRouter.request(`/tasks/${id}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scheduled_start: '2026-03-02T09:00:00Z' }),
    });
    expect(saved.status).toBe(200);
    box.at('2026-03-02T09:00:30Z');
    await box.checkScheduledTasks();
    expect(box.runsOf(id)).toBe(2);
  });
});
