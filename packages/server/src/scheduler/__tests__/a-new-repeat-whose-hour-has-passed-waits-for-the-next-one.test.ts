// "Every day at 8" asked for in the afternoon starts tomorrow at 8, not at once.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
vi.mock('../clock.js', () => ({ runSchedulerTick: async () => 'ran' }));
const box = await import('./helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const open = async (args: Record<string, unknown>): Promise<string> => {
  const made = await box.call('work_open', { kind: 'task', goal: 'it is done', allow_duplicate: true, ...args });
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};

describe('a new repeat whose hour has passed', () => {
  it('takes the next real time and keeps the hour asked for', async () => {
    box.at('2026-03-02T15:00:00Z');
    const id = await open({ title: 'Take the pill', scheduled_start: '2026-03-02T08:00', repeat_interval: 1, repeat_unit: 'days' });
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-03T08:00:00Z'));
    await box.checkScheduledTasks();
    expect(box.runsOf(id)).toBe(0);
  });

  it('still starts at once when the time passed a moment ago', async () => {
    box.at('2026-03-04T08:03:00Z');
    const id = await open({ title: 'Stretch', scheduled_start: '2026-03-04T08:00', repeat_interval: 1, repeat_unit: 'days' });
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-04T08:00:00Z'));
  });
});
