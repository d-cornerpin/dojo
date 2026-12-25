// The first pick cannot see a picture and fails: the array it was built from keeps the picture, so a backup that can
// see is sent it.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
}));
vi.mock('../../../../model.js', { spy: true });
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 0 }));

import { runMigrations } from '../../../../../db/migrations.js';
import { advance, initState } from '../../../state.js';
import { runCallLLM, CALL_LLM_PHASE, type CallLLMContext } from '../index.js';
import { callModel } from '../../../../model.js';

const AGENT = 'courier';
beforeEach(() => {
  const db = mockDb.current = new Database(':memory:');
  runMigrations();
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai', 'api_key')").run();
  ['["tools"]', '["tools","vision"]'].forEach((caps, i) => {
    const id = ['blind', 'seeing'][i];
    db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities, context_window, input_cost_per_m, output_cost_per_m)
                VALUES (?, 'p', ?, ?, 1, ?, 200000, 0, 0)`).run(id, id, id, caps);
    db.prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('standard', ?, ?)").run(id, i);
  });
  db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Courier', 'idle')").run(AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

it('the backup that can see is sent the picture the first pick was not', async () => {
  vi.mocked(callModel).mockRejectedValueOnce(new Error('first failed'))
    .mockResolvedValue({ content: 'a red bicycle', toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' } as never);
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'RAWPICTURE' } }] }];
  await runCallLLM(advance(initState({ agentId: AGENT } as unknown as Parameters<typeof initState>[0]), { phase: CALL_LLM_PHASE, loopCount: 1 }), {
    agentId: AGENT, turnCtx: { agentId: AGENT, conversationId: null, root: null }, turnNumber: 2,
    counterparty: { kind: 'user', name: 'the owner', relation: 'owner', channel: 'dashboard', senderId: null, threadId: null },
    isA2ATurn: false, isAutoRouted: true, selection: { modelId: 'blind', routerTier: 'standard', excludedModels: [] },
    messages, systemPrompt: 'you are courier', assembled: { systemEntryIds: [], messageEntryIds: [], reserveTokens: 0 },
    modelContext: {}, volatileFrom: messages.length, steerAwaitingConfirm: null,
    assemblyTurnContext: { latestUserSource: null }, revertTriggerStampOnAbort: () => undefined,
  } as unknown as CallLLMContext);

  const [first, second] = vi.mocked(callModel).mock.calls.map((c) => c[0]);
  expect([first.modelId, second.modelId]).toEqual(['blind', 'seeing']);
  expect(JSON.stringify(first.messages)).not.toContain('RAWPICTURE');
  expect(JSON.stringify(second.messages)).toContain('RAWPICTURE');
});
