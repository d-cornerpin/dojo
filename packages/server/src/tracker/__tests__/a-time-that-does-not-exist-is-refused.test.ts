// A time the model gives for a schedule is refused when the calendar does not have it (Feb 30, month 13, hour 25,
// minute 60), never slid into a day nobody asked for. Its neighbours stay accepted: Feb 28, a real leap day, and
// 02:30 on US spring-forward day, which resolves forward within the same day.
import { describe, it, expect } from 'vitest';
import { readModelTime } from '../tools.js';

describe('a time that does not exist is refused', () => {
  it.each([
    ['Feb 30', '2026-02-30T09:00'],
    ['month 13', '2026-13-01T09:00'],
    ['hour 25', '2026-07-16T25:00'],
    ['minute 60', '2026-07-16T09:60'],
  ])('refuses %s with a plain reason', (_name, time) => {
    const r = readModelTime(time, 'UTC');
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.why).toContain(time);
  });

  it('accepts a plain date and time, with the exact instant', () => {
    expect(readModelTime('2026-02-28T09:00', 'UTC')).toEqual({ ok: true, ms: Date.parse('2026-02-28T09:00:00Z') });
  });

  it('accepts a real leap day', () => {
    expect(readModelTime('2028-02-29T09:00', 'UTC').ok).toBe(true);
  });

  it('accepts a time inside the US spring-forward gap', () => {
    expect(readModelTime('2026-03-08T02:30', 'America/Los_Angeles').ok).toBe(true);
  });
});
