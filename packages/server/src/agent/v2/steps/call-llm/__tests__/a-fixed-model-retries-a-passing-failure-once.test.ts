// What earns the fixed model its one same-model retry. Two halves: the provider libraries stop
// retrying under the Dojo's own (a stub that answers 503 is reached exactly once per `callModel`,
// on the openai form over HTTP), and the ladder's own rule then decides
// which failures are re-dialled: a server error, 'overloaded' or a dropped connection before any
// text, never after.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../../../tools/surface.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../../../../db/connection.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).connectionModule());
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => null }));

/** One queued step per dial: text the model streams, then the error it throws, if any. */
const dialQueue = vi.hoisted(() => [] as Array<{ text?: string; err?: AgentError }>);
/** The model each dial was made with, in order. */
const dials = vi.hoisted(() => [] as string[]);
vi.mock('../../../../model.js', async (orig) => {
  const real = await orig<typeof import('../../../../model.js')>();
  return {
    ...real,
    // A queued step scripts the dial; with none queued the real call runs, over the stub server.
    callModel: (p: ModelCallParams) => (dialQueue.length > 0 ? scripted(p) : real.callModel(p)),
  };
});

import { useProviderWire, callOn, db, wire } from '../../../../__tests__/fixtures/provider-wire.js';
import { StreamingSpeechBuffer } from '../../../../../voice/text-sanitize.js';
import { AgentError } from '../../../../errors.js';
import { classifyProviderError } from '../../../../provider-error.js';
import { STREAM_NO_FINISH_CODE } from '../../../../stream-patience.js';
import { initState, type AgentTurnState } from '../../../state.js';
import { callWithRetryAndFallback, type ModelCallInputs } from '../model-call.js';
import type { ModelCallParams, ModelCallResult } from '../../../../model.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('a fixed model reaches a failing provider exactly once', () => {
  it('the openai form sees one request per callModel, not three', async () => {
    // Three 503s queued so any re-dial would meet the failure too; the library does not retry,
    // so the stub is reached exactly once per call.
    for (let i = 0; i < 3; i++) wire.replies.push({ status: 503 });
    await expect(callOn('openai', false)).rejects.toThrow();
    expect(wire.http).toHaveLength(1);
  });

  it('the anthropic form is built with the libraries own retries off', async () => {
    wire.anthropicReplies.push({ status: 503 });
    await expect(callOn('anthropic', false)).rejects.toThrow();
    expect(wire.anthropic).toHaveLength(1);
    expect(wire.anthropicClients.map((opts) => opts.maxRetries)).toEqual([0]);
  });

  it('the oauth build of the anthropic form has its retries off and carries its token', async () => {
    db.current!.prepare("UPDATE providers SET auth_type = 'oauth' WHERE id = 'p-anthropic'").run();
    (await import('../../../../model.js')).clearClientCache();   // the client is built on the flipped row, not a cached one
    wire.anthropicReplies.push({ status: 503 });
    await expect(callOn('anthropic', false)).rejects.toThrow();
    expect(wire.anthropicClients.map((opts) => opts.maxRetries)).toEqual([0]);
    expect(wire.anthropicClients[0].authToken).toBe('sk-fake-test-key');   // the OAuth construction, not the api-key one
  });
});

const AGENT = 'courier';
const MODEL = 'cloud-a';
const ANSWER = 'Plain answer.';

/** What the provider answered, in the shape `model.ts` carries: the code and the provider's facts. */
function providerStep(status: number): { err: AgentError } {
  return { err: new AgentError('the provider answered', AGENT, { code: 'MODEL_CALL_FAILED', retryable: true, provider: classifyProviderError({ status }) }) };
}

/** A connection reset mid-call: class `network`, no HTTP status. */
function networkStep(): { err: AgentError } {
  const provider = classifyProviderError({ code: 'ECONNRESET', message: 'read ECONNRESET' });
  return { err: new AgentError('the connection dropped', AGENT, { code: 'MODEL_CALL_FAILED', retryable: true, provider }) };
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

const inputs = (onCall = false): ModelCallInputs => ({
  agentId: AGENT,
  turnCtx: {
    phoneStreamBuffer: new StreamingSpeechBuffer(),
    phoneStreamFlushedAny: false,
    phoneStreamCallSid: onCall ? 'CA-test' : null,
    forceReplyPending: false,
  } as unknown as ModelCallInputs['turnCtx'],
  turnNumber: 1,
  messageId: 'msg-1',
  messages: [{ role: 'user', content: 'Is it done?' }] as ModelCallInputs['messages'],
  systemPrompt: 'You are a local model.',
  useTools: false,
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

beforeEach(() => { dialQueue.length = 0; dials.length = 0; });

describe('a provider failure the ladder can retry', () => {
  it('a 503 before any text arrived is answered on the second call', async () => {
    dialQueue.push(providerStep(503), { text: ANSWER });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(dials).toEqual([MODEL, MODEL]);
    expect(out.abandoned === undefined && out.result.content).toBe(ANSWER);
  });

  it('a dropped connection before any text arrived is answered on the second call', async () => {
    dialQueue.push(networkStep(), { text: ANSWER });
    const out = await callWithRetryAndFallback(stateFor(), MODEL, inputs());
    expect(dials).toEqual([MODEL, MODEL]);
    expect(out.abandoned === undefined && out.result.content).toBe(ANSWER);
  });

  it('a dropped connection after text was streamed is thrown after one call', async () => {
    dialQueue.push({ text: ANSWER, err: networkStep().err });
    await expect(callWithRetryAndFallback(stateFor(), MODEL, inputs())).rejects.toThrow();
    expect(dials).toEqual([MODEL]);
  });

  it('two 500s are thrown after exactly two calls', async () => {
    dialQueue.push(providerStep(500), providerStep(500));
    await expect(callWithRetryAndFallback(stateFor(), MODEL, inputs())).rejects.toThrow();
    expect(dials).toEqual([MODEL, MODEL]);
  });

  it('a 429 is thrown after one call: waiting is the remedy, not a re-dial', async () => {
    dialQueue.push(providerStep(429));
    await expect(callWithRetryAndFallback(stateFor(), MODEL, inputs())).rejects.toThrow();
    expect(dials).toEqual([MODEL]);
  });

  it('a stream that ended with no finish signal, after audio was spoken, is not retried', async () => {
    dialQueue.push({ text: ANSWER, err: new AgentError('ended', AGENT, { code: STREAM_NO_FINISH_CODE, retryable: true }) });
    await expect(callWithRetryAndFallback(stateFor(), MODEL, inputs(true))).rejects.toThrow();
    expect(dials).toEqual([MODEL]);
  });

  it('a 500 after text was streamed is not retried', async () => {
    dialQueue.push({ text: ANSWER, err: providerStep(500).err });
    await expect(callWithRetryAndFallback(stateFor(), MODEL, inputs())).rejects.toThrow();
    expect(dials).toEqual([MODEL]);
  });
});
