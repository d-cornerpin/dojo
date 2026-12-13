// When a turn fails, the dashboard line must tell the person his message was kept, and must never
// tell him to retype it. A turn on a schedule, where nobody is watching, says nothing about a kept
// message either: there is no one to keep a message for. Driven through the real recovery door
// (`recoverFromError`) and the real empty-response ladder; only the phone, the socket and the
// engine downstream of the Healer are replaced.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ToolCall } from '@dojo/shared';
import type { ModelContract } from '../../model-contract.js';

const HOME = path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-failure-line-kept');

vi.mock('../../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-failure-line-kept');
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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-failure-line-kept', 'dojo.db'),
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
import { advance, initState, type AgentTurnState } from '../state.js';
import { enqueueSteer } from '../steer-queue.js';
import { messageKeptWords } from '../error-format.js';
import { AgentError } from '../../errors.js';
import { classifyProviderErrorText } from '../../provider-error.js';
import { runEmptyResponse } from '../steps/post-call-classify/empty-response.js';
import type { PostCallClassifyContext } from '../steps/post-call-classify/index.js';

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
 *  gather five errors across cases and change the line under test. */
let nextAgent = 0;
function freshAgent(): string {
  const id = `agent-${++nextAgent}`;
  db().prepare("INSERT INTO agents (id, name, status, model_id) VALUES (?, ?, 'working', 'm-a')").run(id, `Agent ${nextAgent}`);
  return id;
}

/** One failed model call, as the model layer raises it, handed to the real recovery cascade. */
async function failedCall(agentId: string, providerWords: string, isUserFacingTurn: boolean): Promise<void> {
  const state = initState({
    agentId, contextWindow: 128_000, isAutoRouted: false, configuredModelId: 'm-a',
    turnNumber: 1, triggeredByIMessage: false, triggeredByA2AReplyIntent: null,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: null, inboundContext: null,
  });
  const err = new AgentError(providerWords, agentId, {
    code: 'MODEL_CALL_FAILED', provider: classifyProviderErrorText(providerWords),
  });
  await recoverFromError(state, err, { isUserFacingTurn });
}

/** The agent's last `chat:error` toast: the dashboard line the person reads. */
function lastToast(agentId: string): string {
  const line = broadcasts.filter((b) => b.type === 'chat:error' && b.agentId === agentId).at(-1);
  if (!line) throw new Error(`no chat:error broadcast for ${agentId}`);
  return String(line.error);
}

/** The agent's last persisted `role = 'system'` message: the line that also heads its next session. */
function lastSystemNote(agentId: string): string {
  const row = db()
    .prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'system' ORDER BY rowid DESC LIMIT 1")
    .get(agentId) as { content: string } | undefined;
  if (!row) throw new Error(`no system message for ${agentId}`);
  return row.content;
}

/** True when the failed call left a platform error card for this agent: a toast, a history note, either. */
function madePlatformCard(agentId: string): boolean {
  return broadcasts.some((b) => b.type === 'chat:error' && b.agentId === agentId)
    || db().prepare("SELECT 1 FROM messages WHERE agent_id = ? AND role = 'system' LIMIT 1").get(agentId) !== undefined;
}

const UNCLASSIFIED = 'something odd happened in the model call';
const OUT_OF_CREDIT = 'API error 402: {"error":{"message":"Insufficient Balance"}}';
const KEY_STOPPED = 'API error 401: {"error":{"message":"invalid x-api-key"}}';
const NETWORK_DOWN = 'getaddrinfo ENOTFOUND api.example.com';

describe('a person waiting: every failure line says his message was kept', () => {
  it('an error nothing could classify: the toast names the Healer and promises his message back', async () => {
    const id = freshAgent();
    await failedCall(id, UNCLASSIFIED, true);
    expect(lastToast(id)).toBe(
      'Agent hit an error and the Healer is looking into it. Your message is kept and will be tried again by itself; there is no need to send it again.',
    );
  });

  it('an error the Healer reads as permanent: no retry is set, so the toast points at the next message', async () => {
    const id = freshAgent();
    await failedCall(id, 'No model configured for this agent', true);
    expect(lastToast(id)).toContain(messageKeptWords('next-message'));
    expect(lastToast(id)).not.toContain('tried again by itself');
  });

  it('out of credit (402): the toast and the history note both say the message waits for his fix', async () => {
    const id = freshAgent();
    await failedCall(id, OUT_OF_CREDIT, true);
    expect(lastToast(id)).toContain(messageKeptWords('after-fix'));
    expect(lastSystemNote(id)).toContain(messageKeptWords('after-fix'));
  });

  it('a key that stopped working (401): the toast and the history note both say the message waits for his fix', async () => {
    const id = freshAgent();
    await failedCall(id, KEY_STOPPED, true);
    expect(lastToast(id)).toContain(messageKeptWords('after-fix'));
    expect(lastSystemNote(id)).toContain(messageKeptWords('after-fix'));
  });

  it('no network: the failed name lookup makes no platform error card at all; its request waits', async () => {
    const id = freshAgent();
    await failedCall(id, NETWORK_DOWN, true);
    expect(madePlatformCard(id)).toBe(false);
  });
});

describe('a turn on a schedule, nobody watching: no line about a kept message, no request to retype', () => {
  const ASKS_FOR_A_RETYPE = /send\b[^.]*\bagain|new message/i;

  for (const [what, words] of [
    ['an error nothing could classify', UNCLASSIFIED],
    ['out of credit (402)', OUT_OF_CREDIT],
    ['a key that stopped working (401)', KEY_STOPPED],
  ] as const) {
    it(`${what}: the toast says nothing about a kept message and asks for nothing retyped`, async () => {
      const id = freshAgent();
      await failedCall(id, words, false);
      expect(lastToast(id)).not.toContain('Your message is kept');
      expect(lastToast(id)).not.toMatch(ASKS_FOR_A_RETYPE);
      // The two platform errors also write a history note; a job turn's note stays as it was.
      if (words !== UNCLASSIFIED) {
        expect(lastSystemNote(id)).not.toContain('Your message is kept');
        expect(lastSystemNote(id)).not.toMatch(ASKS_FOR_A_RETYPE);
      }
    });
  }

  it('no network: the failed name lookup makes no platform error card on a job turn either', async () => {
    const id = freshAgent();
    await failedCall(id, NETWORK_DOWN, false);
    expect(madePlatformCard(id)).toBe(false);
  });
});

// The give-up lines of the empty-response ladder, through the real `runEmptyResponse`.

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

const reArmSpy = vi.fn();

const modelResult = (): PostCallClassifyContext['result'] => ({
  content: '', toolCalls: [] as ToolCall[],
  inputTokens: 10, outputTokens: 300, stopReason: 'end_turn',
} as unknown as PostCallClassifyContext['result']);

const ctxFor = (over: Partial<PostCallClassifyContext> = {}): PostCallClassifyContext => ({
  agentId: 'courier',
  turnNumber: 11,
  configuredModelId: 'test-model',
  result: modelResult(),
  reArmIfStrandedNoAnswer: reArmSpy,
  turnCtx: {
    startAckSteerRequested: false,
    engineStartAckDeliveredThisTurn: false,
    address: { kind: 'person', name: 'the owner' },
  },
  isA2ATurn: false,
  isEngineTurn: false,
  counterpartyIsAgentSender: false,
  hasUnansweredUser: true,
  triggerRow: null,
  // A live phone call never gets the must-answer call (`replyCanBeRequired`), so when the ladder
  // gives up, its toast is the last word on the turn.
  inboundChannel: 'phone',
  ...over,
} as unknown as PostCallClassifyContext);

/** A turn that already spent the silent retry and already took the empty-response nudge: this
 *  model call going back empty again is the ladder's give-up. */
function stateAfterFiredNudge(): AgentTurnState {
  const base = initState({
    agentId: 'courier', contextWindow: 128_000, isAutoRouted: false,
    configuredModelId: 'test-model', turnNumber: 11, triggeredByIMessage: false,
    triggeredByA2AReplyIntent: null, lastUserMessageContent: 'the message that got no answer',
  } as Parameters<typeof initState>[0]);
  return advance(base, {
    retriedEmptyResponse: true,
    steerQueue: enqueueSteer(base.steerQueue, { floor: 'empty-response', content: '[System: empty]', atLoop: 3 }),
  });
}

describe('the empty reply give-up: the line to a waiting person keeps his message', () => {
  it('a person is waiting: the give-up toast keeps his message and never asks him to send it again', () => {
    const out = runEmptyResponse(stateAfterFiredNudge(), ctxFor({ hasUnansweredUser: true }));
    expect(out.directive).toBe('exit');
    const toast = lastToast('courier');
    expect(toast).toContain(messageKeptWords('next-message'));
    // What is forbidden is a command to retype this message; the kept sentence's own "send any message" is the way out.
    expect(toast).not.toMatch(/send (?:it|your|the) message again|send a new message/i);
  });

  it('nobody is waiting: the give-up toast says nothing about a kept message and asks for nothing retyped', () => {
    const out = runEmptyResponse(stateAfterFiredNudge(), ctxFor({ hasUnansweredUser: false, triggerRow: null }));
    expect(out.directive).toBe('exit');
    const toast = lastToast('courier');
    expect(toast).not.toContain('Your message is kept');
    expect(toast).not.toMatch(/send\b[^.]*\bagain/i);
  });
});
