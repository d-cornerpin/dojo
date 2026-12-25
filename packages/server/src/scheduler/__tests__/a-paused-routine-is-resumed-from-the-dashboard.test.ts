// The owner starts a paused routine again from its card.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
vi.mock('../clock.js', () => ({ runSchedulerTick: async () => 'ran' }));
const box = await import('./helpers/missed-runs-box.js');
const { trackerRouter } = await import('../../gateway/routes/tracker.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const open = async (args: Record<string, unknown>): Promise<string> => {
  const made = await box.call('work_open', { kind: 'task', goal: 'it is done', allow_duplicate: true, ...args });
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};

describe('a paused routine is resumed from the dashboard', () => {
  it('waits for its next time again, and a running one has nothing to resume', async () => {
    box.at('2026-03-05T07:00:00Z');
    const id = await open({ title: 'Put the bins out', scheduled_start: '2026-03-05T20:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    const resume = () => trackerRouter.request(`/tasks/${id}/resume`, { method: 'POST' });
    expect((await resume()).status).toBe(409);
    await box.call('work_schedule', { action: 'pause', task_id: id });
    box.at('2026-03-09T21:00:00Z');
    expect((await resume()).status).toBe(200);
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-10T20:00:00Z'));
    expect(box.db().prepare('SELECT is_paused, schedule_status FROM work WHERE id = ?').get(id)).toEqual({ is_paused: 0, schedule_status: 'waiting' });
  });
});
