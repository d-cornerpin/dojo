// Every model request is told where the stable conversation ends. The first attempt of a turn sends the
// append-only array and carries that array's boundary; a retry, fallback or re-fit sends the loop's own
// array and carries the loop's `volatileFrom`. A re-fit hands its new boundary back with the new array,
// and the injections report the boundary of what they sent.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../../../tools/surface.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../../../../db/connection.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).connectionModule());
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => null }));
vi.mock('../../../receipt.js', () => ({ writeContextReceipt: () => undefined }));
vi.mock('../../../../runtime.js', () => ({ enforceModelCapabilities: async () => ({ useTools: true }) }));

/** One queued step per dial: text the model streams, then the error it throws, if any. */
const dialQueue = vi.hoisted(() => [] as Array<{ text?: string; err?: AgentError }>);
/** The full params of each dial, in order: this test reads the boundary, not just the model id. */
const calls = vi.hoisted(() => [] as ModelCallParams[]);
vi.mock('../../../../model.js', async (orig) => {
  const real = await orig<typeof import('../../../../model.js')>();
  return {
    ...real,
    // A queued step scripts the dial; with none queued the real call runs, over the stub server.
    callModel: (p: ModelCallParams) => (dialQueue.length > 0 ? scripted(p) : real.callModel(p)),
  };
});

import { useProviderWire } from '../../../../__tests__/fixtures/provider-wire.js';
import { StreamingSpeechBuffer } from '../../../../../voice/text-sanitize.js';
import { AgentError } from '../../../../errors.js';
import { classifyProviderError } from '../../../../provider-error.js';
import { advance, initState, type AgentTurnState } from '../../../state.js';
import { callWithRetryAndFallback, type ModelCallInputs } from '../model-call.js';
import { injectAndRecord, type PreCallInjectionInputs } from '../pre-call-injections.js';
import type { ModelCallParams, ModelCallResult } from '../../../../model.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const AGENT = 'courier';
const MODEL = 'cloud-a';
const ANSWER = 'Plain answer.';

/** What the provider answered, in the shape `model.ts` carries: the code and the provider's facts. */
function providerStep(status: number): { err: AgentError } {
  return { err: new AgentError('the provider answered', AGENT, { code: 'MODEL_CALL_FAILED', retryable: true, provider: classifyProviderError({ status }) }) };
}

async function scripted(p: ModelCallParams): Promise<ModelCallResult> {
  calls.push(p);
  const step = dialQueue.shift()!;
  for (const piece of step.text?.match(/[\s\S]{1,60}/g) ?? []) p.onChunk?.(piece);
  if (step.err) throw step.err;
  return { content: step.text ?? '', toolCalls: [], inputTokens: 10, outputTokens: 3, stopReason: 'end_turn' };
}

const stateFor = (): AgentTurnState => initState({
  agentId: AGENT,
  contextWindow: 32_768,
  isAutoRouted: false,
  configuredModelId: MODEL,
  turnNumber: 1,
  triggeredByIMessage: false,
  triggeredByA2AReplyIntent: null,
  lastUserMessageContent: 'Is it done?',
  lastUserMessageId: 'msg-in',
  inboundChannel: null,
  inboundContext: null,
});

/** What the first attempt sends: the append-only array, with its own stable region. */
const FIRST_SEND = [
  { role: 'user', content: 'Is it done?' },
  { role: 'assistant', content: 'Checking.' },
  { role: 'user', content: 'And the total?' },
] as ModelCallInputs['messages'];

/** Past every assembly budget an unknown model gets (200_000 × 0.96 minus the reserve), so the re-fit
 *  asked for below has an array too big for the dialed model and must return one with its own boundary. */
const OVERFLOW = 'q'.repeat(800_000);

const inputs = (): ModelCallInputs => ({
  agentId: AGENT,
  turnCtx: {
    phoneStreamBuffer: new StreamingSpeechBuffer(),
    phoneStreamFlushedAny: false,
    phoneStreamCallSid: null,
    forceReplyPending: false,
  } as unknown as ModelCallInputs['turnCtx'],
  turnNumber: 1,
  messageId: 'msg-1',
  messages: [{ role: 'user', content: OVERFLOW }] as ModelCallInputs['messages'],
  systemPrompt: 'You are a local model.',
  isAutoRouted: false,
  isA2ATurn: false,
  excludedModels: [],
  revertTriggerStampOnAbort: () => undefined,
  assembled: {} as ModelCallInputs['assembled'],
  routerTier: null,
  counterparty: { kind: 'user' } as ModelCallInputs['counterparty'],
  volatileFrom: 4,
  assemblyTurnContext: { latestUserSource: null },
  firstSend: FIRST_SEND,
  firstSendStableUntil: 7,
});

beforeEach(() => { dialQueue.length = 0; calls.length = 0; });

describe('the call is told where the stable conversation ends', () => {
  it('the first attempt carries the stable region of the append-only array', async () => {
    dialQueue.push({ text: ANSWER });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(out.abandoned === undefined && out.result.content).toBe(ANSWER);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.stableUntil).toBe(7);
  });

  it("the same-model retry carries the loop's boundary, not the first attempt's", async () => {
    dialQueue.push(providerStep(503), { text: ANSWER });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(out.abandoned === undefined && out.result.content).toBe(ANSWER);
    expect(calls).toHaveLength(2);
    // The retry sends the loop's own array, so it is told the loop's boundary.
    expect(calls[1]!.stableUntil).toBe(4);
  });

  it('the re-fit the call may ask for answers with its own boundary, or says nothing needs re-fitting', async () => {
    dialQueue.push({ text: ANSWER });
    await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    const refit = await calls[0]!.refitFor!('cloud-b');
    expect(refit).not.toBeNull();
    expect(refit!.stableUntil).toBe(refit!.messages.length);
  });
});

const injectionInputs = (): PreCallInjectionInputs => ({
  agentId: AGENT, turnNumber: 1, modelId: MODEL,
  messages: [{ role: 'user', content: 'Is it done?' }] as unknown as PreCallInjectionInputs['messages'],
  systemPrompt: 'You are a local model.',
  ctx: {} as PreCallInjectionInputs['ctx'],
  mctx: {} as PreCallInjectionInputs['mctx'],
  volatileFrom: 1,
  counterparty: { kind: 'engine', name: 'engine' } as unknown as PreCallInjectionInputs['counterparty'],
  steerAwaitingConfirm: null,
  turnCtx: { agentId: AGENT, conversationId: null, root: null } as unknown as PreCallInjectionInputs['turnCtx'],
  // The injections read the database through `getDb`, never through this handle.
  db: null as unknown as PreCallInjectionInputs['db'],
});
const firstCallState = (): AgentTurnState => advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });

describe('the injections report where the conversation they sent stays stable', () => {
  it("on a turn's first call the boundary is the one the injections were given", async () => {
    const out = await injectAndRecord(firstCallState(), injectionInputs());
    expect(out.volatileFrom).toBe(1);
  });
});
