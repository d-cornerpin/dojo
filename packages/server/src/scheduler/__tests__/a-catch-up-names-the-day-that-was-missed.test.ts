// A Monday and Tuesday routine sleeps through Tuesday: the catch-up is Tuesday's, not the Monday that ran. A run of
// an every-two-weekdays routine is still caught up a day later.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { onTaskRunComplete } = await import('../runner.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('a catch-up', () => {
  it('names the run that was missed', async () => {
    box.at('2026-03-01T12:00:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Twice a week', goal: 'it is sent', scheduled_start: '2026-03-02T09:00:00Z',
      repeat_unit: 'specific_days', repeat_days_of_week: [1, 2],
    });
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    box.at('2026-03-02T09:00:30Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'complete', 'sent');

    box.at('2026-03-04T10:00:00Z');
    await box.checkScheduledTasks();
    expect(box.runsOf(id)).toBe(2);
    expect(box.triggers()[1]).toMatch(/catch-up of the run due Tue, Mar 3, 2026, 9:00 AM/);
  });

  it('still runs an every-two-weekdays routine more than a day late', async () => {
    box.at('2026-03-01T12:00:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Every second weekday', goal: 'it is posted', scheduled_start: '2026-03-02T09:00:00Z',
      repeat_interval: 2, repeat_unit: 'weekdays', allow_duplicate: true,
    });
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    box.at('2026-03-02T09:00:30Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'complete', 'posted');

    box.at('2026-03-05T15:00:00Z');
    await box.checkScheduledTasks();
    expect(box.runsOf(id)).toBe(2);
  });
});
