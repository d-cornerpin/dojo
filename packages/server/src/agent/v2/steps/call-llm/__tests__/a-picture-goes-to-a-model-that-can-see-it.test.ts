// A routed message with a picture goes to a model that can see it; a blind one takes it only when no healthy
// seeing one is there. A message without a picture keeps the tier's own order.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));
const tooSmall = vi.hoisted(() => new Set<string>());
vi.mock('../reassemble-for-fit.js', () => ({ refusalFor: async (_agent: string, modelId: string) => (tooSmall.has(modelId) ? 'too small' : null) }));
vi.mock('../../../../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 0 }));

import { runMigrations } from '../../../../../db/migrations.js';
import { insertMessage } from '../../../../../memory/message-store.js';
import { holdModelAfterFailure, clearRateLimits } from '../../../../../router/rate-limits.js';
import { openTurnContext, endTurnContext } from '../../../../turn-context.js';
import type { ProviderErrorFacts } from '../../../../provider-error.js';
import { advance, initState, type AgentTurnState } from '../../../state.js';
import { selectModel } from '../model-selection.js';
import type { PromptTurnContext } from '../../../../../prompt/assembler.js';

const AGENT = 'a1';
const db = () => mockDb.current!;
const picked = async (over: Partial<AgentTurnState> = {}): Promise<string | undefined> => {
  const out = await selectModel(advance(initState(AGENT, 'auto'), { loopCount: 1, ...over }), {
    agentId: AGENT, isAutoRouted: true, configuredModelId: 'auto', asked: 'What is on this photo?', conversationId: null, turnNumber: 1,
    turnContext: undefined as unknown as PromptTurnContext, revertTriggerStampOnAbort: () => {},
  });
  return out.said === undefined ? out.selection.modelId : undefined;
};
/** The heavy tier, in this order; 'blind' has no sight, any other model has. */
const heavy = (...ids: string[]): void => ids.forEach((id, priority) => {
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES (?, 'p', ?, ?, ?, 200000, 1)`).run(id, id, id, id === 'blind' ? '["text","tools"]' : '["text","tools","vision"]');
  db().prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('heavy', ?, ?)").run(id, priority);
});
const send = (attachments?: string): void => { insertMessage({
  id: 'm1', agentId: AGENT, role: 'user', content: 'What is on this photo?', turnNumber: 1, channel: 'dashboard', attachments,
} as Parameters<typeof insertMessage>[0]); };
const sendPicture = (): void => send(JSON.stringify([{ fileId: 'f1', filename: 'a.png', mimeType: 'image/png', size: 1, path: '/a.png', category: 'image' }]));

beforeEach(() => {
  tooSmall.clear();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().exec(`
    INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('p', 'P', 'openai', 'api_key', 1);
    INSERT INTO agents (id, name, model_id, status) VALUES ('${AGENT}', 'Desk', 'auto', 'idle');
  `);
});
afterEach(() => { endTurnContext(AGENT); clearRateLimits(); mockDb.current?.close(); mockDb.current = null; });

describe('a routed picture', () => {
  it('goes to the seeing model behind a blind one', async () => {
    heavy('blind', 'sees');
    sendPicture();
    expect(await picked()).toBe('sees');
  });

  it('goes to the next seeing model when the first cannot hold the agent', async () => {
    heavy('sees', 'blind', 'sees-too');
    tooSmall.add('sees');
    sendPicture();
    expect(await picked()).toBe('sees-too');
  });

  it('goes to a seeing model when the one locked for the job no longer holds the agent', async () => {
    heavy('sees', 'blind', 'sees-too');
    tooSmall.add('sees');
    sendPicture();
    expect(await picked({ loopCount: 2, lockedModelId: 'sees', lockedTier: 'heavy' })).toBe('sees-too');
  });

  it('goes to the blind model when the seeing one just failed', async () => {
    heavy('sees', 'blind');
    sendPicture();
    openTurnContext(AGENT).root = { kind: 'ask', id: 'm1', sourceMessageId: 'm1', conversationId: null } as never;
    holdModelAfterFailure(AGENT, 'sees', { class: 'server', status: 500, providerType: null, transportCode: null, retryAfterSeconds: null, basis: 'status' } as ProviderErrorFacts);
    expect(await picked()).toBe('blind');
  });

  it('leaves the order alone when there is none', async () => {
    heavy('blind', 'sees');
    send();
    expect(await picked()).toBe('blind');
  });
});
