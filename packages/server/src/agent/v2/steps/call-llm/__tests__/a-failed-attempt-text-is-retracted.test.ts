// Words an attempt streamed and then failed on must not stay in the owner's chat bubble. The pair a
// loop-cut sends (close the open chunk, retract the bubble) goes out once per attempt that streamed
// text and then failed, before any same-model retry, fallback or give-up. An attempt that streamed
// nothing sends nothing, and a cut that already retracted does not retract twice.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../../../tools/surface.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../../../../db/connection.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).connectionModule());
/** Every event the turn broadcast, in order. */
const sent = vi.hoisted(() => [] as Array<{ type: string; messageId?: string; content?: string; done?: boolean }>);
vi.mock('../../../../../gateway/ws.js', () => ({
  broadcast: (e: { type: string; messageId?: string; content?: string; done?: boolean }) => { sent.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => null }));

/** One queued step per dial: text the model streams, then the error it throws, if any. */
const dialQueue = vi.hoisted(() => [] as Array<{ text?: string; err?: AgentError }>);
const dials = vi.hoisted(() => [] as string[]);
vi.mock('../../../../model.js', async (orig) => {
  const real = await orig<typeof import('../../../../model.js')>();
  return {
    ...real,
    callModel: (p: ModelCallParams) => (dialQueue.length > 0 ? scripted(p) : real.callModel(p)),
  };
});

import { useProviderWire } from '../../../../__tests__/fixtures/provider-wire.js';
import { StreamingSpeechBuffer } from '../../../../../voice/text-sanitize.js';
import { AgentError } from '../../../../errors.js';
import { classifyProviderError } from '../../../../provider-error.js';
import { STREAM_NO_FINISH_CODE } from '../../../../stream-patience.js';
import { initState, type AgentTurnState } from '../../../state.js';
import { callWithRetryAndFallback, type ModelCallInputs } from '../model-call.js';
import type { ModelCallParams, ModelCallResult } from '../../../../model.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const AGENT = 'courier';
const MODEL = 'cloud-a';
const PARTIAL = 'It is almost fi';
const ANSWER = 'Plain answer.';
/** 60 characters, the length the loop rule reads; twenty of them make the answer loop. */
const SENTENCE = 'the model says the same thing '.repeat(2);
const LOOP = SENTENCE.repeat(20);

function providerStep(status: number): { err: AgentError } {
  return { err: new AgentError('the provider answered', AGENT, { code: 'MODEL_CALL_FAILED', retryable: true, provider: classifyProviderError({ status }) }) };
}

async function scripted(p: ModelCallParams): Promise<ModelCallResult> {
  dials.push(p.modelId);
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
  messages: [{ role: 'user', content: 'Is it done?' }] as ModelCallInputs['messages'],
  systemPrompt: 'You are a local model.',
  isAutoRouted: false,
  isA2ATurn: false,
  excludedModels: [],
  revertTriggerStampOnAbort: () => undefined,
  assembled: {} as ModelCallInputs['assembled'],
  routerTier: null,
  counterparty: { kind: 'user' } as ModelCallInputs['counterparty'],
  volatileFrom: 1,
  assemblyTurnContext: { latestUserSource: null },
});

const retracts = (): number => sent.filter((e) => e.type === 'chat:retract' && e.messageId === 'msg-1').length;

beforeEach(() => { sent.length = 0; dialQueue.length = 0; dials.length = 0; });

describe('a failed attempt leaves no half answer in the chat bubble', () => {
  it('a stream cut by a missing finish signal is retracted once, before the retry speaks again', async () => {
    dialQueue.push({ text: PARTIAL, err: new AgentError('ended', AGENT, { code: STREAM_NO_FINISH_CODE, retryable: true }) }, { text: ANSWER });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(out.abandoned === undefined && out.result.content).toBe(ANSWER);
    expect(retracts()).toBe(1);
    const retractAt = sent.findIndex((e) => e.type === 'chat:retract');
    expect(retractAt).toBeGreaterThanOrEqual(0);
    expect(sent.slice(retractAt + 1).some((e) => e.type === 'chat:chunk' && e.content === ANSWER)).toBe(true);
  });

  it('a 500 after text was streamed retracts once before the throw', async () => {
    dialQueue.push({ text: PARTIAL, err: providerStep(500).err });
    await expect(callWithRetryAndFallback(stateFor(), MODEL, inputs())).rejects.toThrow();
    expect(retracts()).toBe(1);
  });

  it('a 503 before any text streamed sends no retract', async () => {
    dialQueue.push(providerStep(503), { text: ANSWER });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(out.abandoned === undefined && out.result.content).toBe(ANSWER);
    expect(retracts()).toBe(0);
  });

  it('a looped answer cut mid-stream is retracted once, not twice', async () => {
    dialQueue.push({ text: LOOP }, { text: ANSWER });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(out.abandoned === undefined && out.result.content).toBe(ANSWER);
    expect(retracts()).toBe(1);
  });
});
