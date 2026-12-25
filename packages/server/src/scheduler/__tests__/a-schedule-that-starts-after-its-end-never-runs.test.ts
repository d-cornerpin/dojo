// A weekday routine set for a weekend has no day it may run on: it is refused, and the engine gives no run.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { calculateNextRun, scheduledTaskFromRow } = await import('../engine.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const weekend = {
  scheduled_start: '2027-01-09T09:00:00Z', repeat_interval: 1, repeat_unit: 'weekdays',
  repeat_end_type: 'on_date', repeat_end_value: '2027-01-10',
};

describe('a schedule whose first possible day is after its end', () => {
  it('has no first run', () => {
    box.at('2027-01-04T12:00:00Z');
    expect(calculateNextRun(scheduledTaskFromRow({ ...weekend, run_count: 0, tz: 'UTC' }))).toBeNull();
  });

  it('is refused when it is set up', async () => {
    box.at('2027-01-04T12:00:00Z');
    const made = await box.call('work_open', { kind: 'task', title: 'Weekend round', goal: 'it is sent', ...weekend });
    expect(made.content).toContain('would never run');
    expect(box.db().prepare("SELECT COUNT(*) AS n FROM work WHERE title = 'Weekend round'").get()).toEqual({ n: 0 });
  });
});
