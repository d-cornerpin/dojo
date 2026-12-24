// OpenRouter refuses, with a 400, to switch reasoning off for some models: the same call asks once more without the switch.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, bodyOf, HISTORY } from './fixtures/provider-wire.js';
import { callModel } from '../model.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('a model whose reasoning cannot be switched off', () => {
  it('a summary refused for that reason is asked again without the switch and returns the text', async () => {
    wire.replies.push({ status: 400, message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' }, { text: 'The summary.' });
    const result = await callModel({
      agentId: 'a-openrouter', modelId: 'm-openrouter', messages: structuredClone(HISTORY), systemPrompt: 'Summarize.', tools: false, purpose: 'memory_summarize',
    });
    expect(result.content).toBe('The summary.');
    expect(bodyOf(0).reasoning).toEqual({ enabled: false });
    expect(bodyOf(1)).not.toHaveProperty('reasoning');
  });
});
