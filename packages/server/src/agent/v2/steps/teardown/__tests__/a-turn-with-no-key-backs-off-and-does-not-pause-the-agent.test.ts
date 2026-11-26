// A turn that dies because the provider has no key is a provider failure the engine placed, like a cut: the turn
// records it, the request goes back to wait, and no silence rung is spent, so the agent is not walked toward a pause.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { finalizeTurnRecord } from '../finalize-record.js';
import { classifyThrownCut, latchEngineCut } from '../../../engine-exit.js';
import { initState } from '../../../state.js';
import type { TeardownContext } from '../index.js';
import { AgentError } from '../../../../errors.js';
import { claimAsk, stampClaimingTurn } from '../../../../../work/store.js';
import { RE_SERVE_MARKER } from '../../../../../work/ask-settlement.js';
import { insertMessage } from '../../../../../memory/message-store.js';

const AGENT = 'agent-no-key';
const CONV = 'conv-dashboard';
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, classification, status) VALUES (?, 'A', 'sensei', 'idle')").run(AGENT);
  db().prepare("INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id) VALUES (?, ?, 'dashboard', 'dashboard', 'owner')").run(CONV, AGENT);
  db().prepare(`INSERT INTO turns (agent_id, turn_number, kind, subject_kind, subject_id, conv_key, answered, effectful_calls, started_at)
    VALUES (?, 1, 'user', 'conv', ?, 'dashboard:owner', 0, 0, datetime('now','-60 seconds'))`).run(AGENT, CONV);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a turn with no key backs off and does not pause the agent', () => {
  it('recorded as a provider failure; the request waits again and spends no silence rung', async () => {
    insertMessage({ id: 'm-ask', agentId: AGENT, role: 'user', content: 'Which of the three should I buy?', conversationId: CONV,
      channel: 'dashboard', senderId: 'owner', lane: 'owner' } as never);
    claimAsk('ask:m-ask', AGENT);
    stampClaimingTurn('ask:m-ask', 1);
    const thrown = new AgentError('No credential found for provider: p', '', { code: 'NO_API_KEY', retryable: false });
    const cut = classifyThrownCut(thrown, AGENT);
    expect(cut).toBe('provider_error');
    const state = latchEngineCut(initState({ agentId: AGENT, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'm', turnNumber: 1,
      triggeredByIMessage: false, triggeredByA2AReplyIntent: null, lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: 'dashboard',
      inboundContext: null }), cut!);
    await finalizeTurnRecord(state, {
      agentId: AGENT, turnCtx: { agentId: AGENT, convKey: 'dashboard:owner' } as never, turnNumber: 1, db: db(), chosenConvKey: 'dashboard:owner',
      chosenConversationId: CONV, terminalAnswerRowId: null, triggerWorkId: null, toolPhaseEndedByRepeats: false,
      counterparty: { kind: 'user', name: 'the owner', relation: 'owner', channel: 'dashboard', senderId: 'owner', senderIsAgent: false } as never,
      isA2ATurn: false, isEngineTurn: false, turnStartedAt: new Date(Date.now() - 60_000).toISOString().slice(0, 19).replace('T', ' '),
      inboundChannel: 'dashboard', inboundContext: null, reArmIfStrandedNoAnswer: vi.fn(), stopStatusHeartbeat: vi.fn(),
    } as unknown as TeardownContext);
    expect(db().prepare('SELECT exit_reason AS r FROM turns WHERE agent_id = ?').get(AGENT)).toEqual({ r: 'provider_error' });
    expect(db().prepare("SELECT state FROM work WHERE id = 'ask:m-ask'").get()).toEqual({ state: 'open' });
    expect(db().prepare(`SELECT COUNT(*) AS n FROM work_events WHERE work_id = 'ask:m-ask' AND kind = 'audit' AND json_extract(payload, '$.marker') = ?
      AND COALESCE(json_extract(payload, '$.cause'), 'silence') = 'silence'`).get(RE_SERVE_MARKER)).toEqual({ n: 0 });
  });
});
