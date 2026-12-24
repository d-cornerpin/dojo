// x-ratelimit-reset-requests (and retry-after) arrive as a duration, not a count of seconds.
// OpenAI sends Go-style durations like "6m0s", "1h2m3s", "250ms"; updateRateLimits used to run
// parseFloat over them, which stops at the first non-digit and reads "6m0s" as 6, "1h2m3s" as 1
// and "250ms" as 250 seconds — so a model is marked limited for a fraction of its real window and
// is retried straight into another 429. A bare number ("30", "1.5") stays seconds; anything the
// parser can't read ("soon", an HTTP date) sets no reset.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { updateRateLimits, getRateLimitInfo, clearRateLimits } from '../rate-limits.js';

function read(headers: Record<string, string>) {
  updateRateLimits('d', headers);
  return getRateLimitInfo('d')!;
}

/** The wait the headers ask for, in seconds, on the stopped clock. */
const waits = (headers: Record<string, string>): number => (read(headers).resetAt - Date.now()) / 1000;

describe('updateRateLimits reads a reset/retry value as seconds', () => {
  beforeEach(() => {
    clearRateLimits();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads a minutes duration: 6m0s is 360 seconds and the matching resetAt', () => {
    const headers = { 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '6m0s' };
    expect(waits(headers)).toBe(360);
  });

  it('reads hours + minutes + seconds: 1h2m3s is 3723 seconds', () => {
    expect(waits({ 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '1h2m3s' })).toBe(3723);
  });

  it('reads milliseconds: 250ms is 0.25 seconds', () => {
    expect(waits({ 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '250ms' })).toBe(0.25);
  });

  it('reads a decimal seconds duration: 1.5s is 1.5', () => {
    expect(waits({ 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '1.5s' })).toBe(1.5);
  });

  it('reads a bare number of seconds: 30 is 30', () => {
    expect(waits({ 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '30' })).toBe(30);
  });

  it('lets retry-after win over x-ratelimit-reset-requests', () => {
    expect(waits({ 'retry-after': '5', 'x-ratelimit-reset-requests': '6m0s' })).toBe(5);
  });

  it('leaves an unrecognized value alone: "soon" gives resetAt 0', () => {
    const info = read({ 'x-ratelimit-remaining': '3', 'x-ratelimit-reset-requests': 'soon' });
    expect(info.resetAt).toBe(0);
  });
});
