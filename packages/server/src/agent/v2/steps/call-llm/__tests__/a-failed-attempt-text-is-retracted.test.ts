// Words an attempt streamed and then failed on must not stay in the owner's chat bubble. The pair a
// loop-cut sends (close the open chunk, retract the bubble) goes out once per attempt that streamed
// text and then failed, before any same-model retry, fallback or give-up. An attempt that streamed
// nothing sends nothing, and a cut that already retracted does not retract twice. The person's Stop takes the
// half answer off the same way, whether the transport throws or hands the half answer back.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../../../tools/surface.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../../../../db/connection.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).connectionModule());
/** Every event the turn broadcast, in order. */
const sent = vi.hoisted(() => [] as Array<{ type: string; messageId?: string; content?: string; done?: boolean; at?: number }>);
vi.mock('../../../../../gateway/ws.js', () => ({
  broadcast: (e: { type: string; messageId?: string; content?: string; done?: boolean }) => { sent.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => null }));

/** One queued step per dial: text the model streams, then the error it throws, if any. */
const dialQueue = vi.hoisted(() => [] as Array<{ text?: string; err?: AgentError; stop?: boolean }>);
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
import { stoppedAgents } from '../../../../shared-state.js';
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
  if (step.stop) stoppedAgents.add(AGENT);
  if (step.err) throw step.err;
  return { content: step.text ?? '', toolCalls: [], inputTokens: 10, outputTokens: 3, stopReason: 'end_turn' };
}

const stateFor = (): AgentTurnState => initState({
  agentId: AGENT,
  contextWindow: 32_768,
  isAutoRouted: false,
  configuredModelId: MODEL,
  turnNumber: 1,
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
  routerTier: null,
  counterparty: { kind: 'user' } as ModelCallInputs['counterparty'],
  volatileFrom: 1,
  assemblyTurnContext: { latestUserSource: null },
});

const retracts = (): number => sent.filter((e) => e.type === 'chat:retract' && e.messageId === 'msg-1').length;

beforeEach(() => { sent.length = 0; dialQueue.length = 0; dials.length = 0; stoppedAgents.clear(); });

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

  it('each piece says where it begins, counted anew after a retraction', async () => {
    dialQueue.push({ text: 'a'.repeat(30) + 'b'.repeat(40), err: new AgentError('ended', AGENT, { code: STREAM_NO_FINISH_CODE, retryable: true }) }, { text: ANSWER });
    await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(sent.filter((e) => e.type === 'chat:chunk' && !e.done).map((e) => e.at)).toEqual([0, 60, 0]);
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

  it.each([
    ['throws', new AgentError('aborted', AGENT, { code: 'MODEL_CALL_FAILED', retryable: false })],
    ['hands the half answer back', undefined],
  ])('a Stop in mid-answer takes the words off when the transport %s', async (_how, err) => {
    dialQueue.push({ text: PARTIAL, stop: true, err });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(out.abandoned).toBeDefined();
    expect(retracts()).toBe(1);
  });

  it('a Stop before any word sends no retract', async () => {
    dialQueue.push({ stop: true });
    await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(retracts()).toBe(0);
  });

  it('a looped answer cut mid-stream is retracted once, not twice', async () => {
    dialQueue.push({ text: LOOP }, { text: ANSWER });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(out.abandoned === undefined && out.result.content).toBe(ANSWER);
    expect(retracts()).toBe(1);
  });
});
