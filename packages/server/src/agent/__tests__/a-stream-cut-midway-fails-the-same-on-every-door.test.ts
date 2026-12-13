// A reply stream that stops midway (one piece, then the connection drops) fails the call the same
// way on every provider door: a retryable AgentError whose provider class is `network`.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire, db } from './fixtures/provider-wire.js';
import { AgentError } from '../errors.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('a stream cut midway fails the same on every door', () => {
  it.each(['openai', 'compatible', 'deepseek', 'openrouter', 'ollama', 'anthropic'] as const)(
    'a stream cut midway on the %s door is a retryable network error', async (form) => {
      (form === 'anthropic' ? wire.anthropicReplies : wire.replies).push({ cut: 'Half an ans' });
      const err = await callOn(form, false).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).provider?.class).toBe('network');
      expect((err as AgentError).retryable).toBe(true);
      const billed = db.current!.prepare('SELECT COUNT(*) AS n FROM cost_records').get() as { n: number };
      expect(billed.n).toBe(form === 'ollama' ? 0 : 1);
    });
});
