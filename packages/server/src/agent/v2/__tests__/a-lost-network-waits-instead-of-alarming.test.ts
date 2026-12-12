// ════════════════════════════════════════════════════════════════════════════════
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
// ════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import OpenAI from 'openai';
import type { ModelContract } from '../../model-contract.js';

const HOME = path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-lost-network-waits');

vi.mock('../../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-lost-network-waits');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-lost-network-waits', 'dojo.db'),
  };
});

const { broadcasts, transport } = vi.hoisted(() => ({
  broadcasts: [] as Array<Record<string, unknown>>,
  transport: [] as string[],
}));
vi.mock('../../../gateway/ws.js', () => ({
  broadcast: (e: Record<string, unknown>) => { broadcasts.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../runtime.js', () => ({
  getAgentRuntime: () => ({
    notifyPrimaryOfInjury: vi.fn(async () => undefined),
    handleMessage: vi.fn(async () => undefined),
  }),
}));
vi.mock('../../a2a-transport.js', () => ({ deliverA2AMessage: vi.fn(async () => ({ delivered: true })) }));
vi.mock('node:child_process', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:child_process')>();
  const record = (...a: unknown[]): string => { transport.push(JSON.stringify(a)); return ''; };
  return { ...orig, default: { ...orig, execSync: record, execFileSync: record }, execSync: record, execFileSync: record };
});
// The bridge runs imsg/osascript through its async runner; the recorder above takes each run, so
// the real programs are never started.
vi.mock('../../services/imessage-run.js', async (importOriginal) => {
  const cp = await import('node:child_process');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    runMessagesProgram: async (program: string, argv: readonly string[], opts: object) => String(cp.execFileSync(program, [...argv], opts)),
    wasCutByTheStop: () => false,
  };
});

// The injury hook is the alarm this behaviour forbids on a lost network: the spy records every ring.
const onAgentInjuredSpy = vi.fn();
vi.mock('../../healer/injury-recovery.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  onAgentInjured: (...args: unknown[]) => onAgentInjuredSpy(...args),
}));

// The empty-response ladder asks its model contract for the silent-retry budget; this suite says 0.
let CONTRACT: ModelContract;
vi.mock('../../model.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  contractForConfiguredModel: () => CONTRACT,
}));

import { runMigrations } from '../../../db/migrations.js';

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

const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'logs'), { recursive: true });
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  transport.length = 0;
  broadcasts.length = 0;
  onAgentInjuredSpy.mockClear();
  CONTRACT = { ...PLAIN };
  d.prepare(`INSERT INTO config (key, value) VALUES ('imessage_approved_senders', ?)`)
    .run(JSON.stringify([{ address: 'owner@example.test', name: 'Owner', is_primary: true }]));
  d.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('prov-a', 'Cloud Provider', 'openai-compatible', 'api_key')`).run();
  d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id) VALUES ('m-a', 'prov-a', 'Model A', 'model-a')`).run();
  d.prepare("INSERT INTO agents (id, name, status, model_id) VALUES ('hl', 'Healer', 'idle', 'm-a')").run();
  d.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'hl')").run();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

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

const PLAIN: ModelContract = {
  id: 'test-model',
  requiresReasoningReplay: false,
  answersInReasoning: false,
  thinkingToggle: 'none',
  rejectsSamplingParamsWhenThinking: false,
  emptyRetryBudget: 0,
  apiRootIsBareHost: false,
  systemPromptCacheMarker: 'none',
} as unknown as ModelContract;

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
