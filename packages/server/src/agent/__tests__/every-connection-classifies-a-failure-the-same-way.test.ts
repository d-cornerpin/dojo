// One failure said the same way by every connection: a 429, a 500, a usage-limit 400 and a dead
// socket each carry one class and one retry answer on all four forms, read from the provider's own
// facts, never from the words this transport happens to hold.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire } from './fixtures/provider-wire.js';
import type { ProviderForm, StubReply } from './fixtures/provider-wire.js';
import type { ProviderErrorClass } from '../provider-error.js';
import { AgentError } from '../errors.js';
import { isRateLimited, clearRateLimits } from '../../router/rate-limits.js';
import { callWithRetryAndFallback, type ModelCallInputs } from '../v2/steps/call-llm/model-call.js';
import type { AgentTurnState } from '../v2/state.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const FORMS: ProviderForm[] = ['ollama', 'openai', 'anthropic', 'sdk'];

/** The same failure pushed to every form, the thrown error per form. Until MODELS-10 turns them off,
 *  the OpenAI library retries a 429, a 500 and a lost connection twice by itself, so that form needs
 *  the reply `openaiTries` times. */
const threwOnEveryForm = async (reply: StubReply, openaiTries = 1): Promise<AgentError[]> => {
  const thrown = await Promise.all(FORMS.map(async (form) => {
    const queue = form === 'anthropic' ? wire.anthropicReplies : form === 'sdk' ? wire.sdkReplies : wire.replies;
    for (let i = 0; i < (form === 'openai' ? openaiTries : 1); i++) queue.push(reply);
    return await callOn(form, false).catch((e) => e);
  }));
  for (const e of thrown) expect(e).toBeInstanceOf(AgentError);
  return thrown as AgentError[];
};

const expectSameVerdict = (errors: AgentError[], cls: ProviderErrorClass, retryable: boolean): void => {
  expect(errors.map((e) => e.provider?.class)).toEqual([cls, cls, cls, cls]);
  expect(errors.map((e) => e.retryable)).toEqual([retryable, retryable, retryable, retryable]);
};

describe('every connection classifies a failure the same way', () => {
  it('a 429 is a rate limit and retryable on every connection', async () => {
    expectSameVerdict(await threwOnEveryForm({ status: 429 }, 3), 'rate_limit', true);
  });

  it('a 500 is a server failure and retryable on every connection', async () => {
    expectSameVerdict(await threwOnEveryForm({ status: 500 }, 3), 'server', true);
  });

  it('a 400 naming a usage limit is our bad request, not retryable, on every connection', async () => {
    expectSameVerdict(await threwOnEveryForm({ status: 400, message: 'usage limit reached' }), 'bad_request', false);
  });

  it('a refused connection is a network failure and retryable on every connection', async () => {
    expectSameVerdict(await threwOnEveryForm({ refused: true }, 3), 'network', true);
  });

  it('a headerless 429 on the Anthropic connection is remembered as a rate limit', async () => {
    clearRateLimits();
    wire.anthropicReplies.push({ status: 429 });
    await expect(callOn('anthropic', false)).rejects.toBeInstanceOf(AgentError);
    expect(isRateLimited('m-anthropic')).toBe(true);
  });
});

// Two Ollama streams that both stop before the answer is over, told apart by the code on the throw:
// the one Ollama never finished is dialled again on the same model, the one Ollama named a fault for is not.
describe('a fixed model re-dials the answer Ollama hung up, not the fault it named', () => {
  const ollamaTurn = (): ModelCallInputs => ({
    agentId: 'a-ollama',
    turnCtx: {
      retryAt: null, forceReplyPending: false, phoneStreamCallSid: null, phoneStreamFlushedAny: false,
      phoneStreamBuffer: { pushRaw: () => '', takeRaw: () => '' },
    } as unknown as ModelCallInputs['turnCtx'],
    turnNumber: 1,
    messageId: 'msg-1',
    messages: [{ role: 'user', content: 'Is it done?' }],
    systemPrompt: 'You are a local model.',
    useTools: false,
    isAutoRouted: false,
    isA2ATurn: false,
    excludedModels: [],
    revertTriggerStampOnAbort: () => {},
    assembled: {} as unknown as ModelCallInputs['assembled'],
    routerTier: null,
    counterparty: { kind: 'user' } as unknown as ModelCallInputs['counterparty'],
    volatileFrom: undefined,
    assemblyTurnContext: {} as unknown as ModelCallInputs['assemblyTurnContext'],
  });
  const run = () => callWithRetryAndFallback({ modelId: 'm-ollama' } as unknown as AgentTurnState, 'm-ollama', ollamaTurn());

  it('a stream that ends without the finish signal gets exactly one same-model retry', async () => {
    wire.replies.push({ unfinished: 'Half an answer' }, { text: 'The whole answer.' });
    const outcome = await run();
    expect(wire.http.length, 'the second request goes to the same model').toBe(2);
    expect(outcome.abandoned).toBeUndefined();
    expect(outcome.abandoned === undefined && outcome.result.content).toBe('The whole answer.');
    expect(outcome.abandoned === undefined && outcome.modelId).toBe('m-ollama');
  });

  it('an error line from Ollama names a fault, so the half answer is not dialled again', async () => {
    wire.replies.push({ errorLine: 'the model could not be loaded' });
    await expect(run()).rejects.toThrow(/could not be loaded/);
    expect(wire.http.length).toBe(1);
  });
});
