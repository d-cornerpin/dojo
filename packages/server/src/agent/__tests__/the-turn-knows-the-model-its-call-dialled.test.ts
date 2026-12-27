// The turn's bag holds the model the turn's own call really dialled (a budget redirect included);
// a utility call of the same agent leaves the field null.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, HISTORY, db } from './fixtures/provider-wire.js';
import { invalidateDailySpendCache } from '../../costs/spend.js';
import { callModel } from '../model.js';
import { openTurnContext, turnContext, endTurnContext } from '../turn-context.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

afterEach(() => { endTurnContext('a-compatible'); endTurnContext('a-openai'); });

const dial = (purpose?: string, form = 'compatible') => callModel({
  agentId: `a-${form}`, modelId: `m-${form}`,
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

  it('a call the daily budget moves to a free model leaves that model in the bag', async () => {
    db.current!.prepare(`INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd, created_at)
      VALUES ('cr-1', 'a-openai', 'm-openai', 'p-openai', 0, 0, 1000, datetime('now'))`).run();
    db.current!.prepare(`UPDATE models SET input_cost_per_m = 0, output_cost_per_m = 0 WHERE id = 'm-ollama'`).run();
    db.current!.prepare(`UPDATE models SET input_cost_per_m = 1, output_cost_per_m = 1 WHERE id <> 'm-ollama'`).run();   // the wall applies, and one model is free
    invalidateDailySpendCache();
    openTurnContext('a-openai');
    await dial('agent_turn', 'openai');
    expect(turnContext('a-openai')?.dialledModelId).toBe('m-ollama');
  });
});
