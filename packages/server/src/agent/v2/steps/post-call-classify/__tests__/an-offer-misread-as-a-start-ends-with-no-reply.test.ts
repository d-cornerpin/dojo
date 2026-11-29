// An offer that waits on the person, misread by the decision model as a promise to start, gets the one promise steer;
// the agent's [no-reply] after it ends the turn: no second steer, nothing more shown or sent, no new work row, and the
// person's request is settled once, by the offer they already have.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
/** The dashboard door: an assistant `chat:message` whose row exists becomes a delivery. */
const broadcastSpy = vi.fn((event: { type?: string; message?: { id?: string; role?: string } }) => {
  const id = event?.type === 'chat:message' && event.message?.role === 'assistant' ? event.message.id : undefined;
  if (!id || !mockDb.current?.prepare('SELECT 1 FROM messages WHERE id = ?').get(id)) return;
  mockDb.current.prepare(
    `INSERT OR IGNORE INTO deliveries (id, agent_id, turn_number, tool, channel, conversation_id, message_id, outcome, created_at)
     VALUES (?, ?, ?, 'dashboard', 'dashboard', ?, ?, 'delivered', datetime('now'))`,
  ).run(`d-${id}`, AGENT, TURN, CONV, id);
});
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: (...a: unknown[]) => broadcastSpy(...(a as [never])) }));
vi.mock('../../../../../services/imessage-bridge.js', () => ({ stripSystemTags: (s: string) => s }));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'active' }));

import { runMigrations } from '../../../../../db/migrations.js';
import { insertMessage } from '../../../../../memory/message-store.js';
import { askIdForMessage, claimAsk, stampClaimingTurn } from '../../../../../work/store.js';
import { settleAsksAtTurnFinalize } from '../../../../../work/ask-settlement.js';
import { advance, initState, type AgentTurnState } from '../../../state.js';
import { runPostCallClassify, type PostCallClassifyContext } from '../index.js';
import { installJudgment } from '../../../../decision-hooks.js';

const AGENT = 'gardenbot';
const CONV = 'conv-1';
const TURN = 12;
const ASK = 'I want to plan the garden this weekend.';
const OFFER = 'Great. Tell me what you want to grow and I will lay it out. Ready when you are.';

let answerKey: string | null;
let state: AgentTurnState;
const turnCtx = { agentId: AGENT, kind: 'user', convKey: 'dashboard:owner', conversationId: CONV, root: { kind: 'ask', id: 'm-ask', conversationId: CONV }, turnNumber: TURN, inboundClassifiedAsWork: true };

async function speak(messageId: string, content: string) {
  const out = await runPostCallClassify(state, {
    agentId: AGENT, turnCtx, turnNumber: TURN, db: mockDb.current, agent: { id: AGENT, name: 'GardenBot' },
    counterparty: { kind: 'user', relation: 'owner', channel: 'dashboard', senderId: null, senderIsAgent: false },
    counterpartyIsAgentSender: false, chosenConvKey: 'dashboard:owner', hasUnansweredUser: true,
    triggerRow: { rowid: 1, id: 'm-ask', content: ASK }, isA2ATurn: false, isEngineTurn: false, isHumanContinuation: false,
    mostRecentIsA2A: false, mostRecentInbound: undefined, pendingEngineEvent: null, unrepliedAssign: null,
    a2aReplyContext: null, a2aReplyAssignMessageId: null, settledContextWakeTurn: false, waitingConvs: [],
    inboundChannel: 'dashboard', latestUserSource: 'dashboard', lastUserMessageContent: ASK, configuredModelId: 'test-model',
    turnStartedAt: new Date().toISOString(), messageId,
    result: { content, toolCalls: [], inputTokens: 10, outputTokens: 5, stopReason: 'end_turn' },
    reArmIfStrandedNoAnswer: vi.fn(), noteTerminalAnswer: (rowId: string) => { answerKey = rowId; },
    deliverEngineUserAck: vi.fn(async () => undefined), startAckRepliedNow: () => false,
  } as unknown as PostCallClassifyContext);
  state = out.state;
  return out;
}

const all = <T>(sql: string, ...p: unknown[]): T[] => mockDb.current!.prepare(sql).all(...p) as T[];

beforeEach(() => {
  answerKey = null;
  installJudgment(async (_q, { state: asked }) => ((asked as { reply: string }).reply === OFFER ? { only_promises_to_start: true } : {}));
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'GardenBot', 'idle', '1970-01-01')").run(AGENT);
  mockDb.current.prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, 'dashboard', 'owner')").run(CONV, AGENT);
  insertMessage({
    id: 'm-ask', agentId: AGENT, role: 'user', content: ASK, lane: 'owner', channel: 'dashboard', senderId: 'owner',
    authorized: true, conversationId: CONV, inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  } as never);
  claimAsk(askIdForMessage('m-ask'), AGENT);
  stampClaimingTurn(askIdForMessage('m-ask'), TURN);
  state = advance(initState({ agentId: AGENT, turnNumber: TURN, lastUserMessageContent: ASK } as Parameters<typeof initState>[0]), { loopCount: 1, modelId: 'test-model' });
});

describe('an offer misread as a start takes the [no-reply] way out', () => {
  it('one steer, then the turn ends; the person has only the offer, and the request settles once on it', async () => {
    const workId = askIdForMessage('m-ask');
    expect((await speak('msg-offer', OFFER)).directive).toBe('continue');
    state = advance(state, { loopCount: 2 });
    expect((await speak('msg-last', '[no-reply]')).directive).toBe('exit');

    expect(state.steerQueue.fired.map((e) => e.floor)).toEqual(['promise-floor']);
    expect(answerKey).toBe('msg-offer');
    expect(all<{ message_id: string }>('SELECT message_id FROM deliveries').map((r) => r.message_id)).toEqual(['msg-offer']);
    expect(all<{ content: string }>("SELECT content FROM messages WHERE role = 'assistant' AND content <> '' AND display_kind = 'agent-text'")
      .map((r) => r.content)).toEqual([OFFER]);
    expect(all<{ id: string }>('SELECT id FROM work').map((r) => r.id)).toEqual([workId]);

    mockDb.current!.prepare(
      `INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered, answer_message_id, pickup_seq)
       VALUES (?, ?, datetime('now','-60 seconds'), datetime('now'), 'answered', 1, ?, (SELECT MAX(seq) FROM messages))`,
    ).run(AGENT, TURN, answerKey);
    expect(settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: TURN })).toEqual({ closed: 1, held: 0, reopened: 0 });
    const ask = mockDb.current!.prepare('SELECT state, result_delivery_id FROM work WHERE id = ?').get(workId) as Record<string, unknown>;
    expect(ask).toEqual({ state: 'done', result_delivery_id: 'd-msg-offer' });
    expect(all<{ payload: string }>('SELECT payload FROM work_events WHERE work_id = ?', workId)
      .some((r) => r.payload.includes('ct0_ask_re_served'))).toBe(false);
  });
});
