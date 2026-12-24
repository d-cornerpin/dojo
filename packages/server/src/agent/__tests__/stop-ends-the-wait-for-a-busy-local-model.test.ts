// A call queued behind another local call ends at once when it is stopped, and leaves the queue.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, HISTORY } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('Stop while waiting for the local model', () => {
  it.each(['local-ollama', 'another-model'])('the slot is held by %s: the waiting call ends without dialling', async (held) => {
    const { getOllamaLock } = await import('../../services/ollama-lock.js');
    const { callModel } = await import('../model.js');
    const lock = getOllamaLock();
    await lock.acquire('p-ollama', held);
    const stop = new AbortController();
    const call = callModel({ agentId: 'a-ollama', modelId: 'm-ollama', messages: structuredClone(HISTORY), systemPrompt: 'You are a helpful agent.', abortSignal: stop.signal });
    const ended = expect(call).rejects.toThrow('Stopped while waiting');
    await vi.waitFor(() => expect(lock.getStatus().sameModelWaiters + lock.getStatus().queuedRequests).toBe(1));
    stop.abort();
    await ended;
    expect(lock.getStatus().sameModelWaiters + lock.getStatus().queuedRequests).toBe(0);
    expect(wire.http).toHaveLength(0);
    lock.release('p-ollama', held);
  });
});
