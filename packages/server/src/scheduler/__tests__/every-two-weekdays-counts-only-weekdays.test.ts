// "Every 2 weekdays" counts working days: from Friday the next one is Tuesday.
import { describe, it, expect } from 'vitest';
import { calculateNextRun, scheduledTaskFromRow } from '../engine.js';

const next = (start: string, last: string): string | null => calculateNextRun(scheduledTaskFromRow({
  id: 't', scheduled_start: start, repeat_interval: 2, repeat_unit: 'weekdays', run_count: 1, last_run_at: last, tz: 'UTC',
}), undefined, Date.parse(last));

describe('every two weekdays', () => {
  it('goes from Friday to Tuesday', () => {
    expect(next('2030-05-10T09:00:00Z', '2030-05-10T09:00:00Z')).toBe('2030-05-14T09:00:00.000Z');
  });

  it('a start on a Saturday counts from the Monday it moved to', () => {
    expect(next('2030-05-11T09:00:00Z', '2030-05-13T09:00:00Z')).toBe('2030-05-15T09:00:00.000Z');
  });
});
