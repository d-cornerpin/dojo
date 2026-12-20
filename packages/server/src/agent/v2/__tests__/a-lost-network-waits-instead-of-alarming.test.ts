// A LOST NETWORK IS A PATIENT WAIT, NOT AN ALARM.
//
// The Mac wakes before Wi-Fi is back, and every model call throws the provider SDK's
// `APIConnectionError`, which buries the real socket error TWO levels down:
// `APIConnectionError` -> `TypeError('fetch failed')` -> `{ code: 'ENOTFOUND' }`.
// A reader that looks one level down finds nothing and classes the call `unknown`, so
// the turn goes red and the owner is texted about a network. The one reader walks the
// `cause` chain, and the predicate the recovery's wait reads says "never connected"
// only for codes that prove nothing was sent: `ECONNRESET` reset a call that DID reach
// a provider, so it is not one of them. Through the recovery door the wait sets the
// turn's `retryAt` about a minute ahead, changes no status and alarms nobody.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import OpenAI from 'openai';

vi.mock('../../../home.js', async () => (await import('../../__tests__/helpers/recovery-door.js')).homeMock('dojo-lost-network-waits'));
vi.mock('../../../db/connection.js', async () => (await import('../../__tests__/helpers/recovery-door.js')).connectionMock('dojo-lost-network-waits'));
vi.mock('../../../gateway/ws.js', async () => (await import('../../__tests__/helpers/recovery-door.js')).wsMock());
vi.mock('../../runtime.js', async () => (await import('../../__tests__/helpers/recovery-door.js')).runtimeMock());
vi.mock('../../a2a-transport.js', async () => (await import('../../__tests__/helpers/recovery-door.js')).a2aTransportMock());
vi.mock('node:child_process', async (orig) => (await import('../../__tests__/helpers/recovery-door.js')).childProcessMock(await orig()));
vi.mock('../../../services/imessage-run.js', async (orig) => (await import('../../__tests__/helpers/recovery-door.js')).imessageRunMock(await orig()));

// The injury hook is the alarm this behaviour forbids on a lost network: the spy records every ring.
const onAgentInjuredSpy = vi.fn();
vi.mock('../../../healer/injury-recovery.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  onAgentInjured: (...args: unknown[]) => onAgentInjuredSpy(...args),
}));

import { broadcasts, db, openRecoveryDb, closeRecoveryDb } from '../../__tests__/helpers/recovery-door.js';

// Each clause boots the real module graph and runs the full migration chain; an import cost, not
// a timing assertion. Nothing here measures time.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
import { recoverFromError } from '../recovery.js';
import { classifyThrownCut, latchEngineCut } from '../engine-exit.js';
import { initState, type AgentTurnState } from '../state.js';
import { AgentError } from '../../errors.js';
import { classifyProviderError, classifyProviderErrorText, neverConnected } from '../../provider-error.js';
import { openTurnContext } from '../../turn-context.js';
import { providerWaitWords } from '../honest-stop-notes.js';

beforeEach(async () => {
  await openRecoveryDb('dojo-lost-network-waits');
  onAgentInjuredSpy.mockClear();
});

afterEach(() => { closeRecoveryDb(); });

/** Each case runs on its own agent, so the error loop pause (5 errors in 2 minutes) can never
 *  gather five errors across cases and change the behaviour under test. */
let nextAgent = 0;
function freshAgent(): string {
  const id = `agent-${++nextAgent}`;
  db().prepare("INSERT INTO agents (id, name, status, model_id) VALUES (?, ?, 'working', 'm-a')").run(id, `Agent ${nextAgent}`);
  return id;
}

function statusOf(agentId: string): string {
  return (db().prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status: string }).status;
}

/** A socket death buried two levels down, wrapped as the OpenAI-style transport throws it. */
function transportFailure(agentId: string, code: string, words: string): AgentError {
  const sdkErr = new OpenAI.APIConnectionError({
    cause: new TypeError('fetch failed', { cause: Object.assign(new Error(words), { code }) }),
  });
  return new AgentError('OpenAI call failed: Connection error.', agentId, {
    code: 'MODEL_CALL_FAILED', retryable: true, provider: classifyProviderError(sdkErr),
  });
}

/** One failed model call, as the model layer raises it, handed to the real recovery cascade. */
async function failedCall(agentId: string, err: unknown, isUserFacingTurn = true, state?: AgentTurnState): Promise<void> {
  const base = state ?? initState({
    agentId, contextWindow: 128_000, isAutoRouted: false, configuredModelId: 'm-a',
    turnNumber: 1, triggeredByIMessage: false, triggeredByA2AReplyIntent: null,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: null, inboundContext: null,
  });
  await recoverFromError(base, err, { isUserFacingTurn });
}

describe('a lost network on an SDK connection', () => {
  it('the two-level wrapper still reads as a network failure that never connected', () => {
    const sdkErr = new OpenAI.APIConnectionError({
      cause: new TypeError('fetch failed', {
        cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.example.com'), { code: 'ENOTFOUND' }),
      }),
    });

    const facts = classifyProviderError(sdkErr);
    expect(facts.class).toBe('network');
    expect(facts.transportCode).toBe('ENOTFOUND');
    expect(neverConnected(facts)).toBe(true);
    // A reset call did reach a provider: the wait on a fresh dial is not its story.
    expect(neverConnected({ ...facts, transportCode: 'ECONNRESET' })).toBe(false);
  });
});

describe('a lost network through the recovery door: the request waits, nobody is alarmed', () => {
  const ENOTFOUND = (): AgentError => transportFailure('waiter', 'ENOTFOUND', 'getaddrinfo ENOTFOUND api.example.com');

  it('the agent keeps the status it had and the turn waits about a minute for a fresh dial', async () => {
    const id = freshAgent();
    const before = statusOf(id);
    const turnCtx = openTurnContext(id);
    await failedCall(id, transportFailure(id, 'ENOTFOUND', 'getaddrinfo ENOTFOUND api.example.com'));

    expect(statusOf(id)).toBe(before); // never `error`
    expect(turnCtx.retryAt).not.toBeNull();
    const waitMs = turnCtx.retryAt! - Date.now();
    expect(waitMs).toBeGreaterThan(55_000);
    expect(waitMs).toBeLessThan(65_000);
  });

  it('no error frame reaches the dashboard and the injury hook stays silent', async () => {
    const id = freshAgent();
    openTurnContext(id);
    await failedCall(id, transportFailure(id, 'ENOTFOUND', 'getaddrinfo ENOTFOUND api.example.com'));

    expect(broadcasts.filter((b) => b.type === 'chat:error' && b.agentId === id)).toHaveLength(0);
    expect(onAgentInjuredSpy).not.toHaveBeenCalled();
  });

  it('the wrapped error still cuts the turn as a provider error, so the hand-back is a wait', () => {
    expect(classifyThrownCut(ENOTFOUND(), 'waiter')).toBe('provider_error');
  });

  it('a call the stream watchdog reset does not take the wait on a fresh dial', async () => {
    const id = freshAgent();
    const turnCtx = openTurnContext(id);
    const cut = latchEngineCut(initState({
      agentId: id, contextWindow: 128_000, isAutoRouted: false, configuredModelId: 'm-a',
      turnNumber: 1, triggeredByIMessage: false, triggeredByA2AReplyIntent: null,
      lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: null, inboundContext: null,
    }), 'stream_idle');
    await failedCall(id, transportFailure(id, 'ENOTFOUND', 'getaddrinfo ENOTFOUND api.example.com'), true, cut);

    expect(turnCtx.retryAt).toBeNull(); // the old path runs
  });

  it('an error that is not a lost network does ring the injury hook', async () => {
    const id = freshAgent();
    openTurnContext(id);
    await failedCall(id, new AgentError('Something broke inside the model call', id, { code: 'MODEL_CALL_FAILED', retryable: false }));

    expect(onAgentInjuredSpy).toHaveBeenCalled();
  });

  it('a rate limit still waits on the provider reset', async () => {
    const id = freshAgent();
    const turnCtx = openTurnContext(id);
    const words = 'API error 429: rate_limit_error';
    await failedCall(id, new AgentError(words, id, {
      code: 'MODEL_CALL_FAILED', retryable: true, provider: classifyProviderErrorText(words),
    }));

    expect(turnCtx.retryAt).not.toBeNull();
    const waitMs = turnCtx.retryAt! - Date.now();
    expect(waitMs).toBeGreaterThan(55_000);
    expect(waitMs).toBeLessThan(65_000);
  });
});

describe('the owner line of a request that has waited past two minutes', () => {
  it('tells the owner his message is kept', () => {
    const id = freshAgent();
    expect(providerWaitWords(id, Date.now() + 60_000)).toContain('Your message is kept');
  });
});
