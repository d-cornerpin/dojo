// One call runs per local model; in the line behind it a waiting person goes first, then the oldest.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('the line for a busy local model', () => {
  it('dials the person\'s turn before background work that was already waiting, then the rest by age', async () => {
    const { getOllamaLock } = await import('../../services/ollama-lock.js');
    const { callModel } = await import('../model.js');
    const { openTurnContext, endTurnContext } = await import('../turn-context.js');
    const lock = getOllamaLock();
    const waiting = () => lock.getStatus().sameModelWaiters;
    const ask = (words: string, abortScope?: 'background') => callModel({
      agentId: 'a-ollama', modelId: 'm-ollama', messages: [{ role: 'user', content: words }], systemPrompt: 'You are a helpful agent.', abortScope,
    });

    await lock.acquire('p-ollama', 'local-ollama');
    const first = ask('first background job');
    await vi.waitFor(() => expect(waiting()).toBe(1));
    const second = ask('second background job');
    await vi.waitFor(() => expect(waiting()).toBe(2));
    openTurnContext('a-ollama').convKey = 'dashboard';
    const person = ask('the person asks');
    const outlives = ask('work that outlives the turn', 'background');
    await vi.waitFor(() => expect(waiting()).toBe(4));
    lock.release('p-ollama', 'local-ollama');
    await Promise.all([first, second, person, outlives]);
    endTurnContext('a-ollama');

    const dialled = wire.http.map((r) => (JSON.parse(r.body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content);
    expect(dialled).toEqual(['the person asks', 'first background job', 'second background job', 'work that outlives the turn']);
  });

  it('dials the person\'s turn before the same agent\'s condense that joined first with the turn open', async () => {
    const { getOllamaLock } = await import('../../services/ollama-lock.js');
    const { callModel } = await import('../model.js');
    const { openTurnContext, endTurnContext } = await import('../turn-context.js');
    const lock = getOllamaLock();
    const waiting = () => lock.getStatus().sameModelWaiters;
    const ask = (words: string, purpose: string) => callModel({
      agentId: 'a-ollama', modelId: 'm-ollama', messages: [{ role: 'user', content: words }], systemPrompt: 'You are a helpful agent.', purpose,
    });

    await lock.acquire('p-ollama', 'local-ollama');
    openTurnContext('a-ollama').convKey = 'dashboard';
    const condense = ask('condense the old rows', 'memory_summarize');
    await vi.waitFor(() => expect(waiting()).toBe(1));
    const person = ask('the person asks', 'agent_turn');
    await vi.waitFor(() => expect(waiting()).toBe(2));
    lock.release('p-ollama', 'local-ollama');
    await Promise.all([condense, person]);
    endTurnContext('a-ollama');

    const dialled = wire.http.map((r) => (JSON.parse(r.body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content);
    expect(dialled).toEqual(['the person asks', 'condense the old rows']);
  });
});
