// Run now on a routine the owner put on hold says so and leaves its next time alone.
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

describe('run now on a held routine', () => {
  it('is refused and the due time stays', async () => {
    box.at('2026-03-02T09:00:00Z');
    const id = await open({ title: 'Water the garden', scheduled_start: '2026-03-02T20:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    const held = await trackerRouter.request(`/tasks/${id}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'paused' }),
    });
    expect(held.status).toBe(200);
    const res = await trackerRouter.request(`/tasks/${id}/run-now`, { method: 'POST' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toContain('on hold');
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-02T20:00:00Z'));
  });
});
