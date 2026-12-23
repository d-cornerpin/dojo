// How a person reads a time: the plain local clock ("1:57 PM"), the date only when the day is not today, the
// year only when it differs. `renderInstant` keeps answering the model's reading, offset and all.

// The renderer formats in the box's local zone, so the pinned cases need a fixed zone set before import.
process.env.TZ = 'America/New_York';

import { describe, it, expect } from 'vitest';
import { renderClockTime, renderInstant } from '../message-stamp.js';

// December is EST (UTC-05:00) in New York: 1:57 PM local is 18:57 UTC.
const NOW = Date.UTC(2026, 11, 20, 19, 30);   // Sun Dec 20, 2026, 2:30 PM local
const AT_157 = '2026-12-20T18:57:00';         // 1:57 PM local, the same day as NOW

describe('a time for a person reads plain local time', () => {
  it('reads the same day as the clock alone: no offset, no leading zero', () => {
    expect(renderClockTime(AT_157, NOW)).toBe('1:57 PM');
    expect(renderClockTime(AT_157, NOW)).not.toContain('UTC');
    expect(renderClockTime(NOW - 33 * 60_000, NOW)).toBe('1:57 PM');   // the epoch-ms form reads the same
  });

  it('leads with the month and day when the day is not today', () => {
    expect(renderClockTime('2026-12-19T18:57:00', NOW)).toBe('Dec 19, 1:57 PM');
  });

  it('leads with the year too only when the year differs', () => {
    expect(renderClockTime('2025-12-19T18:57:00', NOW)).toBe('Dec 19, 2025, 1:57 PM');
  });

  it('reads midnight and noon as 12, never 0', () => {
    expect(renderClockTime('2026-12-20T05:05:00', NOW)).toBe('12:05 AM');
    expect(renderClockTime('2026-12-20T17:05:00', NOW)).toBe('12:05 PM');
  });

  it('gives null for the input that does not parse', () => {
    expect(renderClockTime(null, NOW)).toBeNull();
    expect(renderClockTime('not a date', NOW)).toBeNull();
  });

  it('leaves the model reading of the same instant unchanged', () => {
    expect(renderInstant(AT_157)).toContain('UTC-05:00');
  });
});
