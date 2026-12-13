// A reset time sent as epoch milliseconds holds a model with no requests left until that moment, then frees it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { updateRateLimits, isRateLimited, getRateLimitInfo, clearRateLimits } from '../rate-limits.js';

describe('a reset time in milliseconds is read', () => {
  beforeEach(() => {
    clearRateLimits();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the model until the reset moment, then frees it', () => {
    const resetAt = Date.now() + 30_000;
    updateRateLimits('m', { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetAt) });
    expect(isRateLimited('m')).toBe(true);
    expect(getRateLimitInfo('m')?.resetAt).toBe(resetAt);
    vi.advanceTimersByTime(31_000);
    expect(isRateLimited('m')).toBe(false);
  });

  it('does not hold the model when the reset moment is already past', () => {
    updateRateLimits('m', { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Date.now() - 1_000) });
    expect(isRateLimited('m')).toBe(false);
  });
});
