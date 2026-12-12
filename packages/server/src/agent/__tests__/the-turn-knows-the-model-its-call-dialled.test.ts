// The turn's bag holds the model the turn's own call really dialled (a budget redirect included);
// a utility call of the same agent leaves the field null.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, HISTORY } from './fixtures/provider-wire.js';
import { callModel } from '../model.js';
import { openTurnContext, turnContext, endTurnContext } from '../turn-context.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

afterEach(() => { endTurnContext('a-compatible'); });

const dial = (purpose?: string) => callModel({
  agentId: 'a-compatible', modelId: 'm-compatible',
  messages: structuredClone(HISTORY), systemPrompt: 'You are a helpful agent.',
  purpose,
});

describe('the turn knows the model its call dialled', () => {
  it('the turn’s own call writes the dialled model into the bag', async () => {
    openTurnContext('a-compatible');
    await dial('agent_turn');
    expect(turnContext('a-compatible')?.dialledModelId).toBe('m-compatible');
  });

  it('a utility call of the same agent leaves the field null', async () => {
    openTurnContext('a-compatible');
    await dial(undefined);
    expect(turnContext('a-compatible')?.dialledModelId).toBeNull();
  });
});