// After an empty answer on a routed turn, the silent second try goes to another model of the tier,
// never to one priced above the model that came back empty. Driven through the selection step on a
// migrated DB with the real router selector; scripted: the tier decision.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../memory/embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {},
}));
vi.mock('../../../../../tools/tool-docs.js', async () => {
  const actual = await vi.importActual<typeof import('../../../../../tools/tool-docs.js')>('../../../../../tools/tool-docs.js');
  return { ...actual, measureAgentToolPayloadTokens: async () => 30_000, filterToolsForApiCall: () => [], getAgentAlwaysLoadedTools: () => [] };
});
vi.mock('../../../../../router/decide.js', () => ({
  decideTier: async () => ({ tier: 'light', method: 'semantic', confidence: 0.9, scores: [], rawScore: 0, latencyMs: 1, headVersion: null, queryPreview: '' }),
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { clearRateLimits } from '../../../../../router/rate-limits.js';
import { openTurnContext, endTurnContext } from '../../../../turn-context.js';
import { advance, initState, type AgentTurnState } from '../../../state.js';
import { selectModel } from '../model-selection.js';
import type { PromptTurnContext } from '../../../../../prompt/assembler.js';

const AGENT = 'agent-empty-retry';
const db = (): Database.Database => mockDb.current!;

function seed(models: Array<{ id: string; cost: number }>): void {
  db().prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
                VALUES ('prov', 'P', 'anthropic', 'agent-sdk', 1, datetime('now'), datetime('now'))`).run();
  const model = db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, input_cost_per_m, output_cost_per_m, created_at, updated_at)
    VALUES (?, 'prov', ?, ?, '["text","tools"]', 200000, 4096, 1, ?, ?, datetime('now'), datetime('now'))`);
  const tier = db().prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('light', ?, ?)");
  models.forEach((m, i) => { model.run(m.id, m.id, m.id, m.cost, m.cost * 5); tier.run(m.id, i); });
  db().prepare(`INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
                VALUES (?, 'Dock Desk', 'auto', 'idle', '{}', datetime('now'), datetime('now'))`).run(AGENT);
}

function stateWith(patch: Partial<AgentTurnState> = {}): AgentTurnState {
  const base = initState({ agentId: AGENT, contextWindow: 200_000, isAutoRouted: true, configuredModelId: 'auto', turnNumber: 3 });
  return advance(base, { loopCount: 2, retriedEmptyResponse: true, ...patch });
}

async function picked(state: AgentTurnState): Promise<string | undefined> {
  const out = await selectModel(state, {
    agentId: AGENT, isAutoRouted: true, configuredModelId: 'auto', lastUserMessageContent: 'Is the north dock open?',
    conversationId: null, turnNumber: 3, turnContext: undefined as unknown as PromptTurnContext, revertTriggerStampOnAbort: () => {},
  });
  return out.selection?.modelId;
}

beforeEach(() => {
  clearRateLimits();
  mockDb.current = new Database(':memory:');
  runMigrations();
  openTurnContext(AGENT).dialledModelId = 'A';
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

describe('an empty routed answer is retried on another model', () => {
  it('the model that came back empty is left out when another of the tier costs no more', async () => {
    seed([{ id: 'A', cost: 1 }, { id: 'B', cost: 1 }]);
    expect(await picked(stateWith())).toBe('B');
  });

  it('a dearer model is never taken: the same model is picked', async () => {
    seed([{ id: 'A', cost: 1 }, { id: 'B', cost: 3 }]);
    expect(await picked(stateWith())).toBe('A');
  });

  it('the tier holds only that model: it is picked again', async () => {
    seed([{ id: 'A', cost: 1 }]);
    expect(await picked(stateWith())).toBe('A');
  });

  it('a locked turn keeps its model', async () => {
    seed([{ id: 'A', cost: 1 }, { id: 'B', cost: 1 }]);
    expect(await picked(stateWith({ lockedModelId: 'A', lockedTier: 'light' }))).toBe('A');
  });

  it('without an empty answer the pick is as before', async () => {
    seed([{ id: 'A', cost: 1 }, { id: 'B', cost: 1 }]);
    expect(await picked(stateWith({ retriedEmptyResponse: false }))).toBe('A');
  });
});
