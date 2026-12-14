// A promise's due time lives on its own row and ends only when its due turn has finished on its own record
// (or the turn acted, or the owner stopped it): a thrown turn, a budget stop, a preempted turn and a released
// event all keep the time, so the promise comes back once more.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../../../db/connection.js', async () => (await import('../../../__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => 'ran') }) }));

import { runMigrations } from '../../../../../db/migrations.js';
import { insertEngineEvent, claimEngineEventByRowid } from '../../../../../memory/message-store.js';
import { finalizeTurnRecord } from '../finalize-record.js';
import { latchEngineCut } from '../../../engine-exit.js';
import { markTurnDied } from '../../../turn-record.js';
import { advance, initState, type AgentTurnState } from '../../../state.js';
import { openObligations } from '../../../../../work/store.js';
import type { TeardownContext } from '../index.js';
import { freshReplyDb, testDb, AGENT, T0 } from '../../../__tests__/helpers/reply-sender.js';

const TURN = 7;
const RESET = T0 + 5 * 60_000;
let rowid = 0;

const fresh = (): AgentTurnState => initState({
  agentId: AGENT, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'model-1', turnNumber: TURN,
  triggeredByIMessage: false, triggeredByA2AReplyIntent: null, lastUserMessageContent: null, lastUserMessageId: null,
  inboundChannel: 'dashboard', inboundContext: null,
});
const turnEnds = (state: AgentTurnState, bag: { retryAt?: number; abortHandBack?: boolean } = {}): Promise<void> =>
  finalizeTurnRecord(state, {
    agentId: AGENT, turnNumber: TURN, db: testDb(), chosenConvKey: null, chosenConversationId: null,
    terminalAnswerRowId: null, triggerWorkId: null, toolPhaseEndedByRepeats: false,
    counterparty: { kind: 'user', name: 'the engine', relation: 'engine', channel: 'engine', senderId: null, threadId: null, senderIsAgent: false },
    isA2ATurn: false, isEngineTurn: true, turnStartedAt: '2030-01-01 00:00:00', inboundChannel: 'dashboard', inboundContext: null,
    reArmIfStrandedNoAnswer: () => {}, stopStatusHeartbeat: () => {},
    claimedEngineEvent: { rowid, turnNumber: TURN },
    turnCtx: { agentId: AGENT, root: null, retryAt: bag.retryAt ?? null, abortHandBack: bag.abortHandBack ?? false },
  } as unknown as TeardownContext);
const event = (): { served: number | null; swept: number | null; attempts: number; due: number | null } =>
  testDb().prepare('SELECT served_by_turn AS served, swept_at AS swept, delivery_attempts AS attempts, next_attempt_at AS due FROM messages WHERE seq = ?')
    .get(rowid) as { served: number | null; swept: number | null; attempts: number; due: number | null };
const promise = (): { state: string; due: number | null } =>
  testDb().prepare('SELECT state, next_attempt_at AS due FROM work WHERE id = ?').get('cmt:test') as { state: string; due: number | null };

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  freshReplyDb(runMigrations);
  testDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent,
      wakes, closes_thread, opened_at, updated_at, next_attempt_at)
    VALUES ('cmt:test', 'commitment', ?, 'owner', 'none', 'none', 'open', 'promise', 0, 0, ?, ?, ?)`)
    .run(AGENT, T0, T0, T0);
  rowid = insertEngineEvent({ agentId: AGENT, content: '[SOURCE: PROMISE DUE] call back', originIntent: 'promise_due', work: { taskId: 'cmt:test', runId: null, rootKind: null, rootId: null } }).seq;
  claimEngineEventByRowid({ rowid, agentId: AGENT, turnNumber: TURN });
  testDb().prepare("INSERT INTO turns (agent_id, turn_number, kind, subject_kind, answered, effectful_calls, started_at) VALUES (?, ?, 'engine', 'engine_event', 0, 0, datetime('now'))").run(AGENT, TURN);
});
afterEach(() => { vi.useRealTimers(); });

describe("a promise's time ends only when its due turn finishes", () => {
  it('a silent read-only turn ends the time: the promise is open with no time', async () => {
    await turnEnds(fresh());
    expect(event().served).toBe(TURN);
    expect(promise()).toEqual({ state: 'open', due: null });
  });

  it('the owner Stop of the due turn sweeps the event, clears the time, and the promise stays in open obligations', async () => {
    await turnEnds(latchEngineCut(fresh(), 'stop'), { abortHandBack: true });
    expect(event().swept).not.toBeNull();
    expect(promise()).toEqual({ state: 'open', due: null });
    expect(openObligations(AGENT).some((o) => o.id === 'cmt:test')).toBe(true);
  });

  it('a due turn that threw keeps the time: the promise comes back once more', async () => {
    markTurnDied(AGENT, TURN);
    await turnEnds(fresh());
    expect(event().served).toBe(TURN);
    expect(promise()).toEqual({ state: 'open', due: T0 });
  });

  it('a due turn stopped by budget keeps the time', async () => {
    markTurnDied(AGENT, TURN, 'budget');
    await turnEnds(fresh());
    expect(promise().due).toBe(T0);
  });

  it('a due turn preempted by a barge-in keeps the time: it has not finished', async () => {
    await turnEnds(latchEngineCut(fresh(), 'preempt'));
    expect(event().served).toBe(TURN);
    expect(promise().due).toBe(T0);
  });

  it('a due turn that acted and then threw ends the time: it must not be fired again to do the same thing twice', async () => {
    markTurnDied(AGENT, TURN);
    await turnEnds(advance(fresh(), { nonIdempotentCallsThisTurn: 1 }));
    expect(promise().due).toBeNull();
  });

  it('a due turn preempted after one non-idempotent call ends the time: it acted', async () => {
    await turnEnds(advance(latchEngineCut(fresh(), 'preempt'), { nonIdempotentCallsThisTurn: 1 }));
    expect(promise().due).toBeNull();
  });

  it('a rate limit on the first call releases the event and keeps the time', async () => {
    await turnEnds(advance(latchEngineCut(fresh(), 'provider_error'), { loopCount: 1 }), { retryAt: RESET, abortHandBack: true });
    expect(event().served).toBeNull();
    expect(promise().due).toBe(T0);
  });

  it('an engine cut with no side effect releases the event and keeps the time', async () => {
    await turnEnds(advance(latchEngineCut(fresh(), 'terminated'), { loopCount: 2 }));
    expect(event().served).toBeNull();
    expect(promise().due).toBe(T0);
  });

  it('a scheduler event claimed instead leaves the promise time alone', async () => {
    const other = insertEngineEvent({ agentId: AGENT, content: 'remind the owner to call the plumber', originIntent: 'scheduler', work: null });
    claimEngineEventByRowid({ rowid: other.seq, agentId: AGENT, turnNumber: TURN });
    rowid = other.seq;
    await turnEnds(fresh());
    expect(promise().due).toBe(T0);
  });
});
