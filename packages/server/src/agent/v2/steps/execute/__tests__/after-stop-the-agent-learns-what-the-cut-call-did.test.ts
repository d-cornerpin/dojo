// When a call the owner's Stop cut finishes or fails later, the agent is told what the owner was told; the exact
// send that was cut is warned once before it goes again.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ToolCall } from '@dojo/shared';
import { advance, initState, type AgentTurnState } from '../../../state.js';
import { runExecute, EXECUTE_PHASE, type ExecuteContext, type ExecuteOutcome } from '../index.js';
import { stopAgent } from '../../../../runtime.js';
import { stopWaiterCount } from '../../../../stop-waiters.js';
import * as shared from '../../../../shared-state.js';
import { stopCutOutcome } from '../stop-race.js';

const executeToolSpy = vi.fn();
vi.mock('../../../../tools/index.js', async () => {
  const actual = await vi.importActual<typeof import('../../../../tools/index.js')>('../../../../tools/index.js');
  const { classifyToolResult } = await vi.importActual<typeof import('../../../../tool-outcome.js')>('../../../../tool-outcome.js');
  return {
    ...actual,
    executeTool: async (...a: unknown[]) => classifyToolResult(await executeToolSpy(...(a as []))),
    getFilteredTools: () => [],
  };
});
const broadcasts: Array<Record<string, unknown>> = [];
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: (ev: Record<string, unknown>) => { broadcasts.push(ev); } }));
vi.mock('../../../permissions.js', () => ({ getAgentPermissions: () => ({}) }));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
const recordToolOutcomeSpy = vi.fn(() => 0);
vi.mock('../../attempt-record.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordToolOutcome: (...a: unknown[]) => recordToolOutcomeSpy(...(a as [])),
}));
// Importing the stop door must not pull the turn driver (it has a module-init cycle).
vi.mock('../../../loop.js', () => ({ runV2Turn: vi.fn(async () => undefined) }));

const emptyStmt = { all: () => [], get: () => undefined, run: () => ({ changes: 0 }) };
const fakeDb = {
  prepare: () => emptyStmt,
  exec: () => undefined,
  transaction: (fn: (...a: unknown[]) => unknown) => (...a: unknown[]) => fn(...a),
} as unknown as ExecuteContext['db'];
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => fakeDb }));

const AGENT = 'stop-cut-agent';

function ctxFor(toolCalls: ToolCall[]): ExecuteContext {
  return {
    agentId: AGENT,
    turnCtx: {
      agentId: AGENT, convKey: 'ck-1', conversationId: 'conv-1', servedWork: undefined,
      toolPhaseEndedByRepeats: false, anyToolStartedThisTurn: false,
      startAckSteerRequested: false, 
      refusedOnceSigs: new Set<string>(),
    } as unknown as ExecuteContext['turnCtx'],
    turnNumber: 7,
    db: fakeDb,
    agent: { id: AGENT, name: null } as unknown as ExecuteContext['agent'],
    counterparty: { kind: 'user', relation: 'owner', channel: 'dashboard' } as unknown as ExecuteContext['counterparty'],
    chosenConvKey: 'ck-1',
    hasUnansweredUser: true,
    triggerRow: null,
    triggerWorkId: null,
    triggerConversationId: null,
    turnStartedAt: new Date().toISOString(),
    persistRoutingMarker: vi.fn(),
    engineStartAckDeliveredThisTurn: false,
    deferredDeliveredByAck: false,
    startAckArmed: false,
    startAckArmedAtMs: Date.now(),
    fireStartAckIfOwed: vi.fn(async () => undefined),
    result: { content: '', toolCalls, inputTokens: 10, outputTokens: 5, stopReason: 'tool_use' } as unknown as ExecuteContext['result'],
    messageId: 'msg-1',
    persistedContent: null,
    interAgentTurn: false,
    hasXmlFallbackTools: false,
    effectiveModelIdForPersist: 'test-model',
    engineBlockEscapeHatch: '[escape hatch]',
    engineStartAckAfterMs: 20000,
  } as ExecuteContext;
}

const freshState = (): AgentTurnState =>
  advance(initState(AGENT, 'test-model'), { phase: EXECUTE_PHASE, loopCount: 2 });

const call = (name: string, args: Record<string, unknown> = {}, id = `tc-${name}-${Math.random()}`): ToolCall =>
  ({ id, name, arguments: args } as ToolCall);

/** A tool that never answers. The settle handle lets a clause finish it LATE, after the stop. */
function wedged(): { promise: Promise<unknown>; settle: (r: unknown) => void } {
  let settle!: (r: unknown) => void;
  const promise = new Promise<unknown>((r) => { settle = r; });
  return { promise, settle };
}

const TOO_LONG = Symbol('the turn did not end');
/** The turn, or TOO_LONG if it is still holding after a wait the owner would call "now". */
async function within(ms: number, p: Promise<ExecuteOutcome>): Promise<ExecuteOutcome | typeof TOO_LONG> {
  return Promise.race([p, new Promise<typeof TOO_LONG>((r) => setTimeout(() => r(TOO_LONG), ms))]);
}

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function pressStop(): Promise<void> {
  shared.activeRuns.add(AGENT); // a run is in flight: the stop raises the run's fence
  stopAgent(AGENT);
}

beforeEach(() => {
  vi.clearAllMocks();
  broadcasts.length = 0;
  recordToolOutcomeSpy.mockReturnValue(0);
});

afterEach(() => {
  shared.stoppedAgents.clear();
  shared.stopFencedRuns.clear();
  shared.activeRuns.clear();
  shared.pendingWakeups.clear();
  shared.activeAbortControllers.clear();
});

/** A scenario that ended without sending its cut mail again leaves that unread warning in `stop-race.ts` for the
 *  next scenario of the same agent and call, and reading it is the only door: each scenario ends with the map as it found it. */
afterEach(() => {
  stopCutOutcome(AGENT, call('gmail_send', MAIL));
});

/** One call cut by the owner's Stop while it ran; the function it returns lets the abandoned call end with that result. */
async function cut(tc: ToolCall): Promise<(result: { content: string; isError: boolean }) => Promise<void>> {
  const hang = wedged();
  executeToolSpy.mockImplementation(() => hang.promise);
  const turn = runExecute(freshState(), ctxFor([tc]));
  await tick();
  await pressStop();
  expect(await within(1500, turn)).not.toBe(TOO_LONG);
  return async (result) => { hang.settle({ toolCallId: tc.id, name: tc.name, ...result }); await tick(); };
}
/** What the owner was shown, and what the agent was told, since the test began. */
const cards = (): string[] => broadcasts.filter((b) => b.type === 'chat:error').map((b) => String(b.error));
const notices = (): string[] => broadcasts.filter((b) => b.type === 'interagent:message').map((b) => (b.message as { content: string }).content);

describe('after Stop the agent learns what the cut call did', () => {
  it('a cut mail that went out anyway: the owner gets his card and the agent is told the same line', async () => {
    const args = { to: 'someone@example.com', subject: 's', body: 'b' };
    const land = await cut(call('gmail_send', args));
    expect(notices()).toEqual([]);
    await land({ content: 'Email sent (id abc).', isError: false });
    const card = 'After you pressed Stop: the email had already been sent, and it cannot be called back.';
    expect(cards()).toEqual([card]);
    expect(notices()).toEqual([`[SOURCE: AGENT NOTICE from Stop] The owner pressed Stop while your gmail_send call ${JSON.stringify(args)} was running. He was told: "${card}"`]);
  });

  it('a cut file write that finished anyway: the agent is told too', async () => {
    const land = await cut(call('file_write', { path: 'x.txt', content: 'y' }));
    await land({ content: 'written', isError: false });
    expect(notices()).toEqual(['[SOURCE: AGENT NOTICE from Stop] The owner pressed Stop while your file_write call {"path":"x.txt","content":"y"} was running. '
      + 'He was told: "After you pressed Stop: file_write had already finished, so what it did stands."']);
  });

  it('a cut read: nobody is told anything', async () => {
    const land = await cut(call('web_search', { query: 'q' }));
    await land({ content: 'results', isError: false });
    expect(cards()).toEqual([]);
    expect(notices()).toEqual([]);
  });
});

/** The stopped turn is over: the next turn starts with no stop standing, and every call that reaches the tool door runs. */
function nextTurn(): void {
  shared.stoppedAgents.clear();
  shared.stopFencedRuns.clear();
  shared.activeRuns.clear();
  executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => ({ toolCallId: tc.id, name: tc.name, content: `ran ${tc.id}`, isError: false }));
}
/** One call of a new turn: its result text. */
async function send(name: string, args: Record<string, unknown>): Promise<string> {
  const tc = call(name, args);
  const out = await runExecute(freshState(), ctxFor([tc]));
  return out.state.toolResults.find((r) => r.toolCallId === tc.id)?.content ?? '';
}
const warned = (what: string): string => `[Engine: nothing ran] Not sent. This exact message was being sent when the owner pressed Stop, and ${what}. `
  + 'If it should go as it is, repeat the exact same call now and it will go.';
const MAIL = { to: 'someone@example.com', subject: 's', body: 'b' };

describe('the exact message Stop cut is warned once before it goes again', () => {
  it('a cut mail that went out: the same mail is warned once with what became of it; repeated, it goes; another mail is never warned', async () => {
    const land = await cut(call('gmail_send', MAIL));
    await land({ content: 'Email sent (id abc).', isError: false });
    nextTurn();
    expect(await send('gmail_send', { ...MAIL, body: 'another' })).toMatch(/^ran /);
    const held = await send('gmail_send', MAIL);
    expect(held).toBe(warned('it went, so this same call would send it a second time'));
    expect(held).toContain('second time');
    expect(await send('gmail_send', MAIL)).toMatch(/^ran /);
  });

  it('a cut text that failed: the warning says the Dojo could not confirm it', async () => {
    const text = { to: '+12025550112', body: 'b' };
    const land = await cut(call('sms_send', text));
    await land({ content: 'Error: network error: aborted', isError: true });
    nextTurn();
    expect(await send('sms_send', text)).toBe(warned('the Dojo could not confirm it went out'));
    expect(await send('sms_send', text)).toMatch(/^ran /);
  });

  it('sent again before the cut mail reported back: warned once, and not again after it lands', async () => {
    const land = await cut(call('gmail_send', MAIL));
    nextTurn();
    expect(await send('gmail_send', MAIL)).toBe(warned('it has not reported back yet'));
    await land({ content: 'Email sent (id abc).', isError: false });
    expect(await send('gmail_send', MAIL)).toMatch(/^ran /);
  });

  it('a cut file write repeated runs at once: only a send is warned', async () => {
    const write = { path: 'x.txt', content: 'y' };
    const land = await cut(call('file_write', write));
    await land({ content: 'written', isError: false });
    nextTurn();
    expect(await send('file_write', write)).toMatch(/^ran /);
  });
});
