// Calendar-unit schedules (days, weeks, months, years) keep their local wall-clock time across
// a DST transition, and a task's own tz, not the process timezone, decides how it advances.

import { describe, it, expect } from 'vitest';
import { calculateNextRun, type ScheduledTask } from '../engine.js';

const LA = 'America/Los_Angeles';
const TOKYO = 'Asia/Tokyo';

// Assertions speak wall times because the property under test is that the wall clock is held.
function wallIn(iso: string, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(iso));
}

function task(over: Partial<ScheduledTask>): ScheduledTask {
  return {
    id: 't1', scheduled_start: null, repeat_interval: 1, repeat_unit: 'months',
    repeat_end_type: 'never', repeat_end_value: null, run_count: 1, is_paused: 0,
    last_run_at: null, next_run_at: null, schedule_status: 'waiting', ...over,
  };
}

// Each calendar unit steps across a real US DST transition and keeps its local hour.
// Bases are future dates: the walk advances past now, so a past base would walk to the day the suite runs.
describe('T13: a calendar-unit schedule keeps its wall-clock time across a DST transition', () => {
  it('MONTHLY across fall-back: Nov 1 9:00 AM PDT → Dec 1 9:00 AM PST — the owner\'s shape', () => {
    const next = calculateNextRun(task({
      scheduled_start: '2035-11-01T16:00:00.000Z',   // 9:00 AM PDT
      anchor_time: '2035-11-01T16:00:00.000Z',
      last_run_at: '2035-11-01T16:00:00.000Z',
    }), LA);
    expect(next).not.toBeNull();
    expect(wallIn(next!, LA)).toBe('2035-12-01, 09:00');
    // The stored instant still moves a real hour even though the wall time holds.
    expect(new Date(next!).toISOString()).toBe('2035-12-01T17:00:00.000Z');
  });

  it('MONTHLY three months running, straight through the transition, 9:00 AM every time', () => {
    let iso = '2035-09-01T16:00:00.000Z';
    for (let run = 1; run <= 3; run++) {
      const next = calculateNextRun(task({
        scheduled_start: iso, anchor_time: iso, last_run_at: iso, run_count: run,
      }), LA);
      expect(next).not.toBeNull();
      expect(wallIn(next!, LA).endsWith('09:00')).toBe(true);
      iso = new Date(next!).toISOString();
    }
    expect(wallIn(iso, LA)).toBe('2035-12-01, 09:00');
  });

  it('MONTHLY across spring-forward: Feb 11 → Mar 11, 9:00 AM both times', () => {
    const next = calculateNextRun(task({
      scheduled_start: '2035-02-11T17:00:00.000Z',   // 9:00 AM PST
      anchor_time: '2035-02-11T17:00:00.000Z',
      last_run_at: '2035-02-11T17:00:00.000Z',
    }), LA);
    expect(wallIn(next!, LA)).toBe('2035-03-11, 09:00');
    expect(new Date(next!).toISOString()).toBe('2035-03-11T16:00:00.000Z');
  });

  it('WEEKLY across fall-back: Nov 1 → Nov 8, 9:00 AM both times', () => {
    const next = calculateNextRun(task({
      repeat_unit: 'weeks',
      scheduled_start: '2035-11-01T16:00:00.000Z',
      anchor_time: '2035-11-01T16:00:00.000Z',
      last_run_at: '2035-11-01T16:00:00.000Z',
    }), LA);
    expect(wallIn(next!, LA)).toBe('2035-11-08, 09:00');
    expect(new Date(next!).toISOString()).toBe('2035-11-08T17:00:00.000Z');
  });

  it('WEEKLY across spring-forward: Mar 4 → Mar 11, 9:00 AM both times', () => {
    const next = calculateNextRun(task({
      repeat_unit: 'weeks',
      scheduled_start: '2035-03-04T17:00:00.000Z',
      anchor_time: '2035-03-04T17:00:00.000Z',
      last_run_at: '2035-03-04T17:00:00.000Z',
    }), LA);
    expect(wallIn(next!, LA)).toBe('2035-03-11, 09:00');
  });

  it('YEARLY across a whole DST cycle: Nov 1 2035 → Nov 1 2036, 9:00 AM both times', () => {
    const next = calculateNextRun(task({
      repeat_unit: 'years',
      scheduled_start: '2035-11-01T16:00:00.000Z',
      anchor_time: '2035-11-01T16:00:00.000Z',
      last_run_at: '2035-11-01T16:00:00.000Z',
    }), LA);
    expect(wallIn(next!, LA)).toBe('2036-11-01, 09:00');
  });

  it('DAILY across fall-back keeps the wall time (that day is 25 real hours long)', () => {
    const next = calculateNextRun(task({
      repeat_unit: 'days',
      scheduled_start: '2035-11-03T16:00:00.000Z',
      anchor_time: '2035-11-03T16:00:00.000Z',
      last_run_at: '2035-11-03T16:00:00.000Z',
    }), LA);
    expect(wallIn(next!, LA)).toBe('2035-11-04, 09:00');
    expect(new Date(next!).toISOString()).toBe('2035-11-04T17:00:00.000Z');
  });

  it('CONTROL — a TIME-based unit deliberately does NOT hold wall time: "every 24 hours" is 24 REAL hours', () => {
    // Time-based units step the absolute instant, so the local hour shifts across fall-back.
    const next = calculateNextRun(task({
      repeat_unit: 'hours', repeat_interval: 24,
      scheduled_start: '2035-11-03T16:00:00.000Z',
      anchor_time: '2035-11-03T16:00:00.000Z',
      last_run_at: '2035-11-03T16:00:00.000Z',
    }), LA);
    expect(wallIn(next!, LA)).toBe('2035-11-04, 08:00');
  });
});

// The schedule row's own timezone, not the process timezone, decides its advance.
describe('T13: the schedule row\'s own timezone decides its advance', () => {
  const monthly = {
    scheduled_start: '2035-11-01T16:00:00.000Z',
    anchor_time: '2035-11-01T16:00:00.000Z',
    last_run_at: '2035-11-01T16:00:00.000Z',
  };

  it('a row carrying tz advances in THAT zone, whatever the process timezone is', () => {
    const inLA = calculateNextRun(task({ ...monthly, tz: LA }));
    expect(new Date(inLA!).toISOString()).toBe('2035-12-01T17:00:00.000Z');   // 9 AM PST
    const inTokyo = calculateNextRun(task({ ...monthly, tz: TOKYO }));
    // 16:00Z is 01:00 next-day in Tokyo, which has no DST: +1 month, same instant of day.
    expect(wallIn(inTokyo!, TOKYO)).toBe('2035-12-02, 01:00');
  });

  it('CONTROL: a row with NO tz behaves exactly as today — the box timezone', () => {
    const withoutTz = calculateNextRun(task(monthly));
    const asBox = calculateNextRun(task(monthly), Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(withoutTz).toBe(asBox);
  });

  it('CONTROL: an EXPLICIT argument still wins over the row\'s own zone', () => {
    const explicit = calculateNextRun(task({ ...monthly, tz: LA }), TOKYO);
    expect(wallIn(explicit!, TOKYO)).toBe('2035-12-02, 01:00');
  });

  it('CONTROL: a null tz is not an empty string — it falls back, it does not throw', () => {
    expect(() => calculateNextRun(task({ ...monthly, tz: null }))).not.toThrow();
    expect(calculateNextRun(task({ ...monthly, tz: null }))).toBe(calculateNextRun(task(monthly)));
  });
});
