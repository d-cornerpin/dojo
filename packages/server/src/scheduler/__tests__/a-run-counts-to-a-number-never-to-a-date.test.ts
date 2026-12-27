// A run says "of N" when the schedule ends after N runs, and only its own number when it ends on a date.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const firstRunOf = async (title: string, end: Record<string, unknown>): Promise<string> => {
  box.at('2026-03-02T07:00:00Z');
  const made = await box.call('work_open', {
    kind: 'task', title, goal: 'it is done', scheduled_start: '2026-03-02T08:00:00Z', repeat_interval: 1, repeat_unit: 'days', allow_duplicate: true, ...end,
  });
  expect(made.isError, made.content).toBeFalsy();
  box.at('2026-03-02T08:00:30Z');
  await box.checkScheduledTasks();
  return box.triggers().find((t) => t.includes(title))!;
};

describe('the number of a run', () => {
  it('stands alone when the schedule ends on a date', async () => {
    expect(await firstRunOf('Until the tenth', { repeat_end_type: 'on_date', repeat_end_value: '2026-03-10' })).toContain('[Scheduled Task, Run #1] ');
  });

  it('is counted against the number of runs', async () => {
    expect(await firstRunOf('Three times', { repeat_end_type: 'after_count', repeat_end_value: '3' })).toContain('[Scheduled Task, Run #1 of 3] ');
  });
});
