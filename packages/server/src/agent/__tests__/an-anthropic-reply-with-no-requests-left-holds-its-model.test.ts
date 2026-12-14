// An Anthropic reply that says no requests are left holds its model: the rate-limit headers on a
// successful reply are read off the fetch Response the SDK carries, and a zero count with a reset
// still ahead blocks the model until that reset.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire } from './fixtures/provider-wire.js';
import { isRateLimited, clearRateLimits } from '../../router/rate-limits.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

/** One Anthropic text reply whose headers report the given remaining count, reset one minute out. */
const replyWithRemaining = (remaining: string) => ({
  text: 'Plain answer.',
  headers: {
    'anthropic-ratelimit-requests-remaining': remaining,
    'anthropic-ratelimit-requests-reset': new Date(Date.now() + 60_000).toISOString(),
  },
});

describe('an Anthropic reply with no requests left holds its model', () => {
  it('remaining 0 with a reset ahead holds the model until the reset', async () => {
    clearRateLimits();
    wire.anthropicReplies.push(replyWithRemaining('0'));
    const result = await callOn('anthropic', false);
    expect(result.content).toBe('Plain answer.');
    expect(isRateLimited('m-anthropic')).toBe(true);
  });

  it('remaining 50 leaves the model not rate-limited', async () => {
    clearRateLimits();
    wire.anthropicReplies.push(replyWithRemaining('50'));
    const result = await callOn('anthropic', false);
    expect(result.content).toBe('Plain answer.');
    expect(isRateLimited('m-anthropic')).toBe(false);
  });
});
