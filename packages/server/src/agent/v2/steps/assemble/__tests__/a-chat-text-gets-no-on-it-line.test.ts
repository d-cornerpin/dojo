// The "on it" line follows one rule on every channel: it is asked for only when a person's turn is still going 30 seconds
// in with a tool started and nothing said, never at the first call and never when no tool started, whatever the work
// verdict. On a continued chat question that line is a start line too, and the real answer that follows is the answer.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const emptyStmt = { all: () => [], get: () => undefined, run: () => ({ changes: 0 }) };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => ({ prepare: () => emptyStmt }) }));
vi.mock('../../../../../config/platform.js', () => ({ isPMAgent: () => false, isHealerAgent: () => false, isDreamerAgent: () => false }));
const verdict = { work: false };
vi.mock('../../../classifiers/inbound-routing.js', () => ({ inboundIsWork: async () => verdict.work }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../../../../memory/message-store.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), insertMessageIfAbsent: () => {} }));
vi.mock('../../../../../services/imessage-bridge.js', () => ({ stripSystemTags: (s: string) => s }));

import { initState } from '../../../state.js';
import { recordWorkVerdict } from '../work-verdict.js';
import { runStartAck } from '../../preflight/start-ack.js';
import type { TurnCounterparty } from '../../../counterparty.js';
import { runTerminalText } from '../../post-call-classify/terminal-text.js';
import { START_ACK_ORIGIN_INTENT } from '../../../../../memory/origin-intents.js';

const person = (channel: string, senderIsAgent = false): TurnCounterparty => ({
  kind: 'user', name: 'Owner Example', relation: 'owner', channel, senderId: channel === 'dashboard' ? null : '+12025550112', threadId: null, senderIsAgent,
} as TurnCounterparty);

/** The first call of a turn; true when it asked for a start line. */
async function firstCall(turnCtx: Record<string, unknown> = {}): Promise<boolean> {
  Object.assign(turnCtx, { startAckSteerRequested: false, startAckSteersInjected: 0, startAckSteerInjectedAtLoop: null, inboundClassifiedAsWork: undefined });
  await recordWorkVerdict({ agentId: 'the-agent', loopCount: 1, turnCtx: turnCtx as never, lastUserMessageContent: 'Did the internet go down?', personSaid: 'Did the internet go down?' });
  return turnCtx.startAckSteerRequested === true;
}

/** A turn for this person whose tools are running, with the start-line timer started. */
function timedTurn(counterparty: TurnCounterparty, turnCtx: Record<string, unknown>): ReturnType<typeof runStartAck> {
  Object.assign(turnCtx, { anyToolStartedThisTurn: true, engineStartAckDeliveredThisTurn: false, state: { explicitSendThisTurn: {} } });
  return runStartAck(turnCtx as never, { agentId: 'the-agent', engineStartAckAfterMs: 30_000 } as never, {
    db: { prepare: () => emptyStmt } as never, counterparty,
    triggerRow: { rowid: 1, id: 'm-1', conversation_id: 'conv-1' } as never, turnNumber: 3,
  });
}

beforeEach(() => { verdict.work = false; });
afterEach(() => { vi.useRealTimers(); });

describe('the "on it" line for work', () => {
  it('a chat question asks for nothing at the first call', async () => {
    expect(await firstCall()).toBe(false);
  });

  it('a quick job asks for nothing at the first call or before 30 seconds, so its answer is the one message', async () => {
    verdict.work = true;
    vi.useFakeTimers();
    const turnCtx: Record<string, unknown> = {};
    expect(await firstCall(turnCtx)).toBe(false);
    expect(turnCtx.inboundClassifiedAsWork).toBe(true);
    timedTurn(person('dashboard'), turnCtx);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(turnCtx.startAckSteerRequested).toBe(false);
    clearTimeout(turnCtx.startAckTimer as ReturnType<typeof setTimeout>);
  });

  it('work still going at 30 seconds with nothing said is asked for one start line', async () => {
    verdict.work = true;
    vi.useFakeTimers();
    const turnCtx: Record<string, unknown> = {};
    await firstCall(turnCtx);
    timedTurn(person('imessage'), turnCtx);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(turnCtx.startAckSteerRequested).toBe(true);
  });

  it('an agent-flagged sender never gets one, work or not', async () => {
    verdict.work = true;
    const turnCtx: Record<string, unknown> = {};
    await firstCall(turnCtx);
    expect(timedTurn(person('imessage', true), turnCtx).startAckArmed).toBe(false);
  });
});

describe('the start-line timer on a turn judged one quick action', () => {
  it('a tool still running past 30 seconds gets one start line', async () => {
    vi.useFakeTimers();
    const turnCtx: Record<string, unknown> = {};
    expect(await firstCall(turnCtx)).toBe(false);
    expect(turnCtx.inboundClassifiedAsWork).toBe(false);
    timedTurn(person('dashboard'), turnCtx);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(turnCtx.startAckSteerRequested).toBe(true);
  });

  it('with no tool started at 30 seconds it gets none', async () => {
    vi.useFakeTimers();
    const turnCtx: Record<string, unknown> = {};
    await firstCall(turnCtx);
    timedTurn(person('dashboard'), turnCtx);
    turnCtx.anyToolStartedThisTurn = false;
    await vi.advanceTimersByTimeAsync(30_001);
    expect(turnCtx.startAckSteerRequested).toBe(false);
  });
});

describe('a chat question whose turn carries a running job', () => {
  async function pastTheTimer(turnCtx: Record<string, unknown>): Promise<void> {
    vi.useFakeTimers();
    const out = runStartAck(turnCtx as never, { agentId: 'the-agent', engineStartAckAfterMs: 30_000 } as never, {
      db: { prepare: () => emptyStmt } as never, counterparty: person('dashboard'),
      triggerRow: { rowid: 1, id: 'm-1', conversation_id: 'conv-1' } as never, turnNumber: 3,
    });
    vi.advanceTimersByTime(30_001);
    await out.fireStartAckIfOwed('first-tool');
    clearTimeout(turnCtx.startAckTimer as ReturnType<typeof setTimeout>);
  }
  for (const judged of [false, undefined]) {
    it(`judged ${String(judged)}: the timer asks for its line, it is the start line, and the next line is the answer`, async () => {
      const turnCtx: Record<string, unknown> = { anyToolStartedThisTurn: true, engineStartAckDeliveredThisTurn: false, state: { explicitSendThisTurn: {} },
        servedJob: 'task-hunt', inboundClassifiedAsWork: judged, startAckSteerRequested: false, root: { kind: 'ask', id: 'm-1' } };
      await pastTheTimer(turnCtx);
      expect(turnCtx.startAckSteerRequested).toBe(true);
      const sent: Array<string | null> = [];
      const c = { agentId: 'the-agent', turnCtx, turnNumber: 3, db: { prepare: () => emptyStmt }, agent: { id: 'the-agent', name: 'Agent' },
        counterparty: person('dashboard'), counterpartyIsAgentSender: false, hasUnansweredUser: true, isHumanContinuation: true,
        result: { content: 'On it, still hunting.', toolCalls: [{ id: 'tc1', name: 'file_append', input: {} }], stopReason: 'tool_use' },
        noteTerminalAnswer: vi.fn(), reArmIfStrandedNoAnswer: vi.fn(), startAckRepliedNow: () => false,
        deliverEngineUserAck: vi.fn(async (_t: string, intent: string | null) => { sent.push(intent); }) };
      const sc = { persistedContent: null, interAgentTurn: false, deliberateSurfaceTurn: false, deliveredAsStartLine: false, hasXmlFallbackTools: false, effectiveModelIdForPersist: 'm' };
      const state = { ...initState({ agentId: 'the-agent' } as Parameters<typeof initState>[0]), loopCount: 2 };
      await runTerminalText(state, c as never, sc as never);
      expect([sc.deliveredAsStartLine, sent, c.noteTerminalAnswer.mock.calls.length]).toEqual([true, [START_ACK_ORIGIN_INTENT], 0]);
      c.result.content = '77 clues deep, about two thirds of the way.';
      await runTerminalText(state, c as never, { ...sc, deliveredAsStartLine: false } as never);
      expect([sent, c.noteTerminalAnswer.mock.calls.length]).toEqual([[START_ACK_ORIGIN_INTENT, null], 1]);
    });
  }
});
