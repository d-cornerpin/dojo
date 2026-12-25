// The router's statistics name the model that holds the agent, never a pick passed over before the call.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));
const tooSmall = vi.hoisted(() => new Set<string>());
vi.mock('../reassemble-for-fit.js', () => ({ refusalFor: async (_agent: string, modelId: string) => (tooSmall.has(modelId) ? 'too small' : null) }));
vi.mock('../no-pick-holds.js', () => ({ tellOwnerNoPickHolds: async () => 'nothing holds' }));
vi.mock('../../../../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 0 }));
vi.mock('../../../../../router/decide.js', () => ({
  decideTier: async () => ({ tier: 'light', method: 'semantic', confidence: 0.9, scores: [], rawScore: 0, latencyMs: 1, headVersion: null, queryPreview: '' }),
}));
vi.mock('../../../../../router/routing-view.js', () => ({ routingView: () => [] }));

import { runMigrations } from '../../../../../db/migrations.js';
import { advance, initState } from '../../../state.js';
import { selectModel } from '../model-selection.js';
import type { PromptTurnContext } from '../../../../../prompt/assembler.js';

const AGENT = 'a1';
const route = () => selectModel(advance(initState(AGENT, 'auto'), { loopCount: 1 }), {
  agentId: AGENT, isAutoRouted: true, configuredModelId: 'auto', asked: 'hello', conversationId: null, turnNumber: 1,
  turnContext: undefined as unknown as PromptTurnContext, revertTriggerStampOnAbort: () => {},
});
const logged = () => mockDb.current!.prepare('SELECT selected_model_id AS model, fallback_used AS fell FROM router_log').all();

beforeEach(() => {
  tooSmall.clear();
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(`
    INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('p', 'P', 'anthropic', 'agent-sdk', 1);
    INSERT INTO agents (id, name, model_id, status) VALUES ('${AGENT}', 'Desk', 'auto', 'idle');
  `);
  const model = mockDb.current.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES (?, 'p', ?, ?, '["text","tools"]', 200000, 1)`);
  const tier = mockDb.current.prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('light', ?, ?)");
  ['first', 'second'].forEach((id, priority) => { model.run(id, id, id); tier.run(id, priority); });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the router log', () => {
  it('names the model the turn was built for, marked as a fallback, when the first pick was passed over', async () => {
    tooSmall.add('first');
    await route();
    expect(logged()).toEqual([{ model: 'second', fell: 1 }]);
  });

  it('records no pick when none holds the agent', async () => {
    tooSmall.add('first').add('second');
    await route();
    expect(logged()).toEqual([]);
  });
});
