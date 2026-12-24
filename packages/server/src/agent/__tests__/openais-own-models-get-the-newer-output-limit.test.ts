// OpenAI's own chat models take `max_completion_tokens` (some refuse `max_tokens`); other servers get `max_tokens`.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, bodyOf } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('the field that caps the answer', () => {
  it('OpenAI itself gets max_completion_tokens', async () => {
    await callOn('openai', false);
    expect(bodyOf(0).max_completion_tokens).toBeGreaterThan(0);
    expect(bodyOf(0).max_tokens).toBeUndefined();
  });

  it('a compatible server gets max_tokens', async () => {
    await callOn('compatible', false);
    expect(bodyOf(0).max_tokens).toBeGreaterThan(0);
    expect(bodyOf(0).max_completion_tokens).toBeUndefined();
  });
});
