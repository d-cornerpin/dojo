// The set-up a Stop test shares: a tool door that never answers, the broadcast log, the fake db,
// and the stop state. Mocks each test file writes (`S` = './helpers/stop-scenario.js'):
//
//   vi.mock('../../../../../db/connection.js', async () => (await import(S)).connectionMock());
//   vi.mock('../../../../../gateway/ws.js', async () => (await import(S)).broadcastMock());
//   vi.mock('../../../../permissions.js', async () => (await import(S)).permissionsMock());
//   vi.mock('../../../../../services/presence.js', async () => (await import(S)).presenceMock());
//   vi.mock('../../../../tools/index.js', async () => (await import(S)).toolsMock(await vi.importActual('../../../../tools/index.js')));
//   vi.mock('../../../attempt-record.js', async (orig) => (await import(S)).attemptRecordMock(await orig()));
//   vi.mock('../../../loop.js', async () => (await import(S)).loopMock());
import { vi } from 'vitest';
import type { ToolCall } from '@dojo/shared';
import { classifyToolResult } from '../../../../../tool-outcome.js';
import { advance, type AgentTurnState } from '../../../../state.js';
import { turnState } from '../../../../__tests__/helpers/turn-state.js';
import type { ExecuteContext, ExecuteOutcome } from '../../index.js';
import * as shared from '../../../../../shared-state.js';
import { OnceKeys } from '../../../../../turn-context.js';

export const broadcasts: Array<Record<string, unknown>> = [];
export const executeToolSpy = vi.fn();
export const recordToolOutcomeSpy = vi.fn(() => 0);

export const fakeDb = {
  prepare: () => ({ all: () => [], get: () => undefined, run: () => ({ changes: 0 }) }),
  exec: () => undefined,
  transaction: (fn: (...a: unknown[]) => unknown) => (...a: unknown[]) => fn(...a),
} as unknown as ExecuteContext['db'];

export const connectionMock = () => ({ getDb: () => fakeDb });
export const broadcastMock = () => ({ broadcast: (ev: Record<string, unknown>) => { broadcasts.push(ev); } });
export const permissionsMock = () => ({ getAgentPermissions: () => ({}) });
export const presenceMock = () => ({ getPresence: () => 'away' });
export const loopMock = () => ({ runV2Turn: vi.fn(async () => undefined) });
export const toolsMock = async (actual: Record<string, unknown>) => ({
  ...actual,
  executeTool: async (...a: unknown[]) => classifyToolResult(await executeToolSpy(...(a as []))),
});
export const attemptRecordMock = (orig: Record<string, unknown>) => ({
  ...orig,
  recordToolOutcome: (...a: unknown[]) => recordToolOutcomeSpy(...(a as [])),
});

/** `refusedOnceSigs` is the set the turn's "warned once" rule writes into: a file that tests that rule brings its own. */
export function ctxFor(agentId: string, toolCalls: ToolCall[], refusedOnceSigs: Set<string> = new OnceKeys()): ExecuteContext {
  return {
    agentId,
    turnCtx: {
      agentId, convKey: 'ck-1', conversationId: 'conv-1', servedWork: undefined,
      toolPhaseEndedByRepeats: false, anyToolStartedThisTurn: false,
      startAckSteerRequested: false,
      refusedOnceSigs,
    } as unknown as ExecuteContext['turnCtx'],
    turnNumber: 7,
    db: fakeDb,
    agent: { id: agentId, name: null } as unknown as ExecuteContext['agent'],
    counterparty: { kind: 'user', relation: 'owner', channel: 'dashboard' } as unknown as ExecuteContext['counterparty'],
    chosenConvKey: 'ck-1', hasUnansweredUser: true,
    triggerRow: null, triggerWorkId: null, triggerConversationId: null,
    turnStartedAt: new Date().toISOString(),
    persistRoutingMarker: vi.fn(), engineStartAckDeliveredThisTurn: false, deferredDeliveredByAck: false,
    startAckArmed: false, startAckArmedAtMs: Date.now(),
    fireStartAckIfOwed: vi.fn(async () => undefined),
    result: { content: '', toolCalls, inputTokens: 10, outputTokens: 5, stopReason: 'tool_use' } as unknown as ExecuteContext['result'],
    messageId: 'msg-1', persistedContent: null, interAgentTurn: false, hasXmlFallbackTools: false,
    effectiveModelIdForPersist: 'test-model', engineBlockEscapeHatch: '[escape hatch]', engineStartAckAfterMs: 20000,
  } as ExecuteContext;
}

/** The phase name is written out: the execute step must not be imported at the top (its mocked tool door imports this file). */
export const freshState = (agentId: string): AgentTurnState =>
  advance(turnState(agentId, 'test-model', { turnNumber: 7 }), { phase: 'execute', loopCount: 2 });

export const call = (name: string, args: Record<string, unknown> = {}, id = `tc-${name}-${Math.random()}`): ToolCall =>
  ({ id, name, arguments: args } as ToolCall);

/** A tool that never answers. The settle handle lets a clause finish it LATE, after the stop. */
export function wedged(): { promise: Promise<unknown>; settle: (r: unknown) => void } {
  let settle!: (r: unknown) => void;
  const promise = new Promise<unknown>((r) => { settle = r; });
  return { promise, settle };
}

export const TOO_LONG = Symbol('the turn did not end');
/** The turn, or TOO_LONG if it is still holding after a wait the owner would call "now". */
export async function within(ms: number, p: Promise<ExecuteOutcome>): Promise<ExecuteOutcome | typeof TOO_LONG> {
  return Promise.race([p, new Promise<typeof TOO_LONG>((r) => setTimeout(() => r(TOO_LONG), ms))]);
}

export const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function pressStop(agentId: string): Promise<void> {
  // The runtime pulls the mocked db/ws/loop modules, whose factories import this file: loaded here, not at the top.
  const { stopAgent } = await import('../../../../../runtime.js');
  shared.activeRuns.add(agentId); // a run is in flight: the stop raises the run's fence
  stopAgent(agentId);
}

/** Clears what every case leaves behind: mock calls, broadcast events, and the shared stop state. */
export function resetStopScenario(): void {
  vi.clearAllMocks();
  broadcasts.length = 0;
  recordToolOutcomeSpy.mockReturnValue(0);
  shared.stoppedAgents.clear(); shared.stopFencedRuns.clear(); shared.activeRuns.clear();
  shared.pendingWakeups.clear(); shared.activeAbortControllers.clear();
}
