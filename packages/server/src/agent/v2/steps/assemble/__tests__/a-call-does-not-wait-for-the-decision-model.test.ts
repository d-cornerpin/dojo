// ════════════════════════════════════════════════════════════════════════════════════
// A live call waits for no small local model. The embedder already obeys this law
// (twilio/__tests__/a-live-call-waits-for-no-embedder.test.ts); the decision model is next.
// Before the model is called, the work judgment serves ONE prompt line, `conversationalTurn`;
// so on a call turn the word list answers that line at once, and the model's verdict is
// recorded on the turn UNAWAITED, where the turn's end still reads it. Every other turn
// waits for the judgment as before. The outside world is the `assemble` contract's mocks;
// the judgment itself is a gate: it holds its answer until the test opens it.
// ════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { advance, type AgentTurnState } from '../../../state.js';
import { turnState } from '../../../__tests__/helpers/turn-state.js';
import {
  runAssemble,
  ASSEMBLE_PHASE,
  type AssembleContext,
} from '../index.js';
import { openTurnContext, endTurnContext } from '../../../../turn-context.js';
import { installJudgment } from '../../../../decision-hooks.js';

// ── The step's outside world: the contract's mocks, unchanged. ──
const assembleContextSpy = vi.fn();
vi.mock('../../../../../memory/assembler.js', () => ({
  assembleContext: (...a: unknown[]) => assembleContextSpy(...(a as [])),
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => undefined }));
const emptyStmt = { all: () => [], get: () => undefined, run: () => ({ changes: 0 }) };
const fakeDb = { prepare: () => emptyStmt } as unknown as AssembleContext['db'];
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => fakeDb }));
vi.mock('../../../../../techniques/store.js', () => ({
  listTechniques: () => [],
  getTechniqueDetail: () => null,
  recordTechniqueUse: () => undefined,
}));
vi.mock('../../../../../memory/embeddings.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../memory/embeddings.js')>()),
}));
const injectRegistryMessageSpy = vi.fn((id: string, messages: unknown[]) => {
  (messages as Array<Record<string, unknown>>).push({ role: 'user', content: `<${id}>` });
  return true;
});
vi.mock('../../../../../prompt/registry/assembler.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../prompt/registry/assembler.js')>()),
  injectRegistryMessage: (...a: unknown[]) => injectRegistryMessageSpy(...(a as [string, unknown[]])),
}));

const startAckRepliedNowSpy = vi.fn(() => false);

// ── The judgment as a gate: every ask is recorded and held until `answerJudgment` opens it. ──
const asked: Array<{ question: string; message: string }> = [];
const resolvers: Array<(answer: Record<string, boolean> | null) => void> = [];

function aJudgmentThatHoldsItsAnswer(): void {
  asked.length = 0;
  resolvers.length = 0;
  installJudgment((question, ask) => {
    asked.push({ question, message: (ask.state as { message: string }).message });
    return new Promise<Record<string, boolean> | null>((resolve) => { resolvers.push(resolve); });
  });
}

function answerJudgment(answer: Record<string, boolean>): void {
  resolvers.shift()!(answer);
}

/** A turn bag as a live call carries it, opened the way the loop opens it. */
function callBag(): AssembleContext['turnCtx'] {
  const bag = openTurnContext('courier');
  bag.address = { kind: 'person', isOwner: true, senderId: 'owner-1', inboundChannel: 'phone', name: 'Owner' } as never;
  return bag;
}

// The bag is the ONE entry in `openContexts`, so opening a default bag must not happen when the
// caller supplies its own: `onCall` reads the map, not the passed `turnCtx`.
function ctxFor(overrides: Partial<AssembleContext> = {}): AssembleContext {
  return {
    agentId: 'courier',
    turnCtx: overrides.turnCtx ?? callBag(),
    turnNumber: 7,
    db: fakeDb,
    contextModelId: 'test-model',
    contextWindow: 200000,
    counterparty: { kind: 'user', id: 'owner', displayName: 'Owner' } as unknown as AssembleContext['counterparty'],
    chosenConvKey: 'ck-1',
    hasUnansweredUser: true,
    isA2ATurn: false,
    isEngineTurn: false,
    isNotificationTurn: false,
    lastUserMessageContent: 'hello',
    latestTtsEngine: null,
    latestUserSource: 'text',
    mostRecentIsA2A: false,
    pendingEngineEvent: null,
    waitingConvs: [],
    engineStartAckDeliveredThisTurn: false,
    startAckRepliedNow: startAckRepliedNowSpy,
    ...overrides,
  };
}

/** Loop 1: the turn's first round, where the judgment and the verdict live. */
function freshState(): AgentTurnState {
  return advance(turnState('courier', 'test-model', { turnNumber: 7 }), { phase: ASSEMBLE_PHASE, loopCount: 1 });
}

const ASSEMBLED = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  systemPrompt: `you are courier`,
  messages: [{ role: 'user', content: 'hello' }],
  freshTailDropped: 0,
  reserveTokens: 100,
  systemEntryIds: [],
  messageEntryIds: [],
  allocation: null,
  ...over,
});

function conversationalTurnPassedToAssembler(): boolean | undefined {
  return (assembleContextSpy.mock.calls[0]?.[2] as { conversationalTurn?: boolean } | undefined)?.conversationalTurn;
}

/** One macrotask tick: every pending microtask chain (an already-resolved judgment's
 *  continuations) has run, so "still unwritten" here means the gate is what holds it. */
const oneTick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  startAckRepliedNowSpy.mockReturnValue(false);
  injectRegistryMessageSpy.mockImplementation((id: string, messages: unknown[]) => {
    (messages as Array<Record<string, unknown>>).push({ role: 'user', content: `<${id}>` });
    return true;
  });
  assembleContextSpy.mockResolvedValue(ASSEMBLED());
});

afterEach(() => {
  endTurnContext('courier');
});

describe('a call does not wait for the decision model', () => {
  it('a call turn is assembled and handed to the model while the judgment is still open, asked once', async () => {
    aJudgmentThatHoldsItsAnswer();
    const bag = callBag();

    const out = await runAssemble(freshState(), ctxFor({ turnCtx: bag }));

    expect(out.directive).toBe('proceed');
    expect(asked.map((a) => a.question)).toEqual(['inbound_routing']);
    await oneTick();
    expect(bag.inboundClassifiedAsWork).toBeUndefined();   // the gate never answered; nothing was written
  });

  it('when the judgment then answers, the turn carries its verdict', async () => {
    aJudgmentThatHoldsItsAnswer();
    const bag = callBag();

    await runAssemble(freshState(), ctxFor({ turnCtx: bag }));
    answerJudgment({ needs_several_steps: true });
    await oneTick();

    expect(bag.inboundClassifiedAsWork).toBe(true);
    expect(asked).toHaveLength(1);                          // one judgment per turn, whoever asked first
  });

  it('a chat request on a call is marked conversational at once; one the word list calls work is not', async () => {
    aJudgmentThatHoldsItsAnswer();
    const chat = ctxFor();                                  // 'hello': the word list says not work
    await runAssemble(freshState(), chat);
    expect(conversationalTurnPassedToAssembler()).toBe(true);

    aJudgmentThatHoldsItsAnswer();
    assembleContextSpy.mockClear();
    const work = ctxFor({ lastUserMessageContent: 'pull the report summarize it and email it' });
    await runAssemble(freshState(), work);
    expect(conversationalTurnPassedToAssembler()).toBe(false);
  });

  it('a dashboard voice turn does not wait either, and still carries the verdict when it lands', async () => {
    aJudgmentThatHoldsItsAnswer();
    const bag = openTurnContext('courier');
    bag.address = { kind: 'person', isOwner: true, senderId: 'owner-1', inboundChannel: 'voice', name: 'Owner' } as never;

    const out = await runAssemble(freshState(), ctxFor({ turnCtx: bag, latestUserSource: 'voice' }));

    expect(out.directive).toBe('proceed');
    expect(conversationalTurnPassedToAssembler()).toBe(true);
    answerJudgment({ needs_several_steps: true });
    await oneTick();
    expect(bag.inboundClassifiedAsWork).toBe(true);

    // From the next round the landed verdict decides, not the word list.
    assembleContextSpy.mockClear();
    await runAssemble(advance(freshState(), { loopCount: 2 }), ctxFor({ turnCtx: bag, latestUserSource: 'voice' }));
    expect(conversationalTurnPassedToAssembler()).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it('a typed dashboard turn still waits for the judgment', async () => {
    aJudgmentThatHoldsItsAnswer();
    const bag = openTurnContext('courier');
    bag.address = { kind: 'person', isOwner: true, senderId: 'owner-1', inboundChannel: 'dashboard', name: 'Owner' } as never;

    const running = runAssemble(freshState(), ctxFor({ turnCtx: bag }));
    let finished = false;
    running.then(() => { finished = true; }, () => { finished = true; });
    await oneTick();
    expect(finished).toBe(false);                           // the judgment is open: the turn has not reached the model

    answerJudgment({ needs_several_steps: false });
    const out = await running;
    expect(out.directive).toBe('proceed');
    expect(asked).toHaveLength(1);
    expect(bag.inboundClassifiedAsWork).toBe(false);
    expect(conversationalTurnPassedToAssembler()).toBe(true);   // the model's verdict, not the word list, marked this turn
  });
});
