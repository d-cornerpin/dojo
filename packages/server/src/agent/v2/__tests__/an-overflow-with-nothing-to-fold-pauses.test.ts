// A provider overflow on an agent with nothing outside its protected recent part to summarise: the forced pass
// writes nothing and dials no writer, the brake arms, and the turn waits for the brake's expiry instead of waking
// at once into the same refusal. Real: the recovery, the forced pass, the brake, the park. Scripted: the writer.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
const seen = vi.hoisted(() => ({ summaries: 0 }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../owed.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), armOwedClock: () => undefined }));
vi.mock('../../../services/imessage-bridge.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), sendAlert: () => undefined }));
vi.mock('../../../memory/embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
}));
vi.mock('../../../providers/anthropic-sdk.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callAnthropicViaSdk: async () => { seen.summaries++; return { content: 'A short summary.', toolCalls: [], inputTokens: 10, outputTokens: 5, stopReason: 'end_turn' }; },
}));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { AgentError } from '../../errors.js';
import { initState } from '../state.js';
import { recoverFromError } from '../recovery.js';
import { endTurnContext } from '../../turn-context.js';
import { liveTurn } from './helpers/live-turn.js';
import { LOW_YIELD_BACKOFF_MS, __resetBrakesForTests } from '../../../memory/compaction-brakes.js';
import { __resetFullContextWaitForTests } from '../full-context-wait.js';

const AGENT = 'agent-overflow-empty';
const MODEL = 'm-overflow-32k';
const WINDOW = 32_768;
const db = (): Database.Database => mockDb.current!;
const jobDue = (): number | null => (db().prepare("SELECT MIN(next_attempt_at) AS due FROM work WHERE agent_id = ? AND kind = 'task'").get(AGENT) as { due: number | null }).due;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  mockDb.current = new Database(':memory:');
  runMigrations();
  __resetBrakesForTests();
  __resetFullContextWaitForTests();
  seen.summaries = 0;
  db().prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('prov', 'P', 'anthropic', 'agent-sdk', 1)`).run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
    VALUES (?, 'prov', 'Small', 'sonnet', '["text","tools"]', ?, 4096, 1)`).run(MODEL, WINDOW);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'Counter', ?, 'working', '{}')").run(AGENT, MODEL);
  insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'Count the crates.', turnNumber: 1 });
  insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: 'Forty crates.', turnNumber: 1 });
});
afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); mockDb.current = null; });

async function overflowTurn(turnNumber: number): Promise<void> {
  const ask = (db().prepare("SELECT id FROM messages WHERE agent_id = ? AND role = 'user' LIMIT 1").get(AGENT) as { id: string }).id;
  liveTurn(AGENT, { turnNumber, root: { kind: 'ask', id: ask, sourceMessageId: ask } });
  const state = initState({
    agentId: AGENT, contextWindow: WINDOW, isAutoRouted: false, configuredModelId: MODEL, turnNumber,
    triggeredByIMessage: false, triggeredByA2AReplyIntent: null, lastUserMessageContent: 'Count the crates.',
    lastUserMessageId: ask, inboundChannel: 'dashboard', inboundContext: null,
  });
  const overflow = new AgentError('prompt is too long: 40000 tokens > 32768 maximum', AGENT, { code: 'context_overflow' });
  try { await recoverFromError(state, overflow, { isUserFacingTurn: true }); } finally { endTurnContext(AGENT); }
}

describe('an overflow with nothing to summarise', () => {
  it('ends in one pause until the brake lets go, not an immediate wake, and the pause repeats on the clock only', async () => {
    await overflowTurn(2);
    expect(seen.summaries, 'nothing to summarise: no writer is dialled').toBe(0);
    expect(jobDue(), 'the turn waits for the brake, not a wake now').toBeGreaterThanOrEqual(Date.now() + LOW_YIELD_BACKOFF_MS - 1_000);

    vi.setSystemTime(Date.now() + LOW_YIELD_BACKOFF_MS + 1);
    await overflowTurn(3);
    expect(seen.summaries).toBe(0);
    expect(jobDue(), 'the woken turn that overflows again pauses again').toBeGreaterThanOrEqual(Date.now() + LOW_YIELD_BACKOFF_MS - 1_000);
  });
});
