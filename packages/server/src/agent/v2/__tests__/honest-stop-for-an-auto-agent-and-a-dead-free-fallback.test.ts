// ════════════════════════════════════════════════════════════════════════════════
// t149 F5 + F6 — TWO HONEST STOPS THAT WENT TO THE ERROR PATH.
//
// F5 (walk L140-22b): an AUTO agent whose every routed model is too small for its instructions and
// tools. The first assembly of a routed turn is sized for the largest window the router opens a tier
// on, so when that window cannot hold the agent, no routed pick can. The assembler refused (and
// carded) — but `classifyHonestStop` returned null for every auto agent ("a routed turn has its own
// exit"), so the refusal went to the error path: the agent was marked errored, the Healer was called.
// A pinned agent in the same state (t148) is parked with the `nofit:` card. Same condition, same stop.
//
// F6 (walk L148-1/3/4/6): the money wall redirects a walled call to a free model. (a) It announced
// "Using <free model> instead" BEFORE the free model had answered, on every walled call (a turn's
// calls, its utility dials), so the owner read it two or three times per message. (b) With the free
// model unreachable the redirected call threw the transport's error, which the turn took for a fault:
// "[System: Your last turn hit an unexpected error]" x5, Healer cards, agents paused after repeated
// errors, texts. With the limit standing and no free model answering, the cause is the limit: the
// platform's honest stop, told once.
//
// THE DOOR: `runV2Turn` and the real `callModel` (its wall, the real redirect, the real ollama
// transport against a stub endpoint) on the real migration chain.
// ════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

// The mocks: helpers/spied-turn.ts. This file records deliveries, keeps the budget real and reaches the real model door.
vi.mock('../../../db/connection.js', async () => (await import('./helpers/spied-turn.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async (orig) => (await import('./helpers/spied-turn.js')).recordingSocketMock(await orig()));
vi.mock('../../model.js', async (orig) => (await import('./helpers/spied-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/spied-turn.js')).toolsMock(await orig()));
vi.mock('../steps/call-llm/vision-gate.js', async () => (await import('./helpers/spied-turn.js')).visionGateMock());
vi.mock('../../runtime.js', async () => (await import('./helpers/spied-turn.js')).runtimeMock());
vi.mock('../../pending-attachments.js', async () => (await import('./helpers/spied-turn.js')).pendingAttachmentsMock());
vi.mock('../../../costs/tracker.js', async (orig) => (await import('./helpers/spied-turn.js')).budgetedTrackerMock(await orig()));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/spied-turn.js')).embeddingsMock());
vi.mock('../../../services/imessage-bridge.js', async () => (await import('./helpers/spied-turn.js')).imessageMock());
vi.mock('../../../memory/compaction.js', async (orig) => (await import('./helpers/spied-turn.js')).compactionMock(await orig()));
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/spied-turn.js')).assemblerMock());
vi.mock('../../../config/platform.js', async () => (await import('./helpers/spied-turn.js')).platformMock());
vi.mock('../../spawner.js', async () => (await import('./helpers/spied-turn.js')).spawnerMock());
vi.mock('../../errors.js', async (orig) => (await import('./helpers/spied-turn.js')).errorsMock(await orig()));
vi.mock('../../../healer/injury-recovery.js', async () => (await import('./helpers/spied-turn.js')).injuryMock());
vi.mock('../../../vault/maintenance.js', async () => (await import('./helpers/spied-turn.js')).maintenanceMock());
vi.mock('../../../services/capabilities.js', async () => (await import('./helpers/spied-turn.js')).capabilitiesMock());
vi.mock('../../../services/presence.js', async () => (await import('./helpers/spied-turn.js')).presenceMock());
vi.mock('../../../router/decide.js', async () => (await import('./helpers/spied-turn.js')).decideMock());
vi.mock('../../../tools/tool-docs.js', async (orig) => (await import('./helpers/spied-turn.js')).toolDocsMock(await orig()));
vi.mock('../../../logger.js', async () => (await import('./helpers/spied-turn.js')).loggerMock());

import {
  mockDb, toolPayload, broadcastSpy, callModelSpy, executeToolSpy, handleMessageSpy, onAgentInjuredSpy,
  isContextOverflowErrorMock, recordErrorMock, recordCostSpy, sendAlertSpy, assembleContextMock, loggerWarnSpy,
  loggerErrorSpy, realModel, migratedDb,
} from './helpers/spied-turn.js';

import { runV2Turn } from '../loop.js';
import {
  stoppedAgents, recoveryRunStreak, pendingWakeups,
  doomedPrefillCompactionSpent, declaredPatienceHonestFailTurn,
} from '../../shared-state.js';
import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';

const AGENT = 'primary';
const ANSWER = 'Yes, the north dock is open today.';

function setupTestDb(): Database.Database {
  const db = migratedDb(runMigrations);
  mockDb.current = db;
  db.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('test-provider', 'Test', 'anthropic', 'agent-sdk', 1)`).run();
  const model = db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, input_cost_per_m, output_cost_per_m)
    VALUES (?, 'test-provider', ?, ?, '["text","tools"]', ?, 4096, 1, ?, ?)`);
  model.run('test-model', 'Test Model', 'test-1', 200_000, 3, 15);   // priced: the budget wall applies
  model.run('m-tiny', 'Tiny', 'tiny', 64_000, 0, 0);                  // free, and too small for this agent
  const tier = db.prepare('INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, 0)');
  tier.run('light', 'm-tiny');
  tier.run('standard', 'test-model');
  tier.run('heavy', 'test-model');
  db.prepare(
    `INSERT INTO agents (id, name, model_id, status, config, classification)
     VALUES (?, 'Dock Desk', 'test-model', 'idle', '{}', 'sensei')`,
  ).run(AGENT);
  db.prepare(
    `INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at)
     VALUES ('conv-desk', ?, 'dashboard', NULL, 'owner', datetime('now'))`,
  ).run(AGENT);
  insertMessage({
    id: 'msg-user-1', agentId: AGENT, role: 'user', content: 'Is the north dock open today?',
    turnNumber: 1, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-desk',
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  });
  return db;
}

/** The owner's daily limit, and what has been spent against it in the last 24 hours. */
function budget(limitUsd: number, spentUsd: number): void {
  db().prepare(`INSERT OR REPLACE INTO budgets (id, scope, limit_usd, period) VALUES ('global_daily', 'global', ?, 'daily')`).run(limitUsd);
  db().prepare(`INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd)
                VALUES ('spent-today', ?, 'test-model', 'test-provider', 1000, 1000, ?)`).run(AGENT, spentUsd);
}

const db = (): Database.Database => mockDb.current!;
const noFreeModel = (): void => { db().prepare(`UPDATE models SET is_enabled = 0 WHERE id = 'm-tiny'`).run(); };

beforeEach(async () => {
  mockDb.current = setupTestDb();
  coldImport1.invalidateDailySpendCache();
  coldImport2.__resetStarvedWindowsForTests();
  for (const s of [broadcastSpy, callModelSpy, executeToolSpy, handleMessageSpy, onAgentInjuredSpy, recordCostSpy,
    loggerWarnSpy, loggerErrorSpy, assembleContextMock, recordErrorMock, sendAlertSpy]) s.mockClear();
  callModelSpy.mockReset();
  assembleContextMock.mockImplementation(async () => ({
    systemPrompt: '<system prompt>',
    messages: [{ role: 'user', content: 'Is the north dock open today?' }] as Array<Record<string, unknown>>,
  }));
  isContextOverflowErrorMock.mockImplementation(() => false);
  recordErrorMock.mockImplementation(() => false);
  toolPayload.tokens = 2_000;
  stoppedAgents.clear(); recoveryRunStreak.clear(); doomedPrefillCompactionSpent.clear();
  declaredPatienceHonestFailTurn.clear(); pendingWakeups.clear();
  // The scripted provider. The REAL wall in `callModel` decides first: while the limit stands it
  // throws exactly what it throws on a user's box; past it, the provider answers.
  callModelSpy.mockImplementation(async (p: { agentId: string; modelId: string }) => {
    coldImport1.invalidateDailySpendCache();
    const priced = p.modelId === 'test-model';
    if (priced && !checkBudget(p.agentId, 0.01).allowed) return realModel.callModel!(p);
    return { content: ANSWER, toolCalls: [], inputTokens: 10, outputTokens: 5, stopReason: 'end_turn' };
  });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** Everything the owner was shown about this agent: chat rows broadcast and notices. */
function ownerSaw(): string[] {
  return broadcastSpy.mock.calls.map((c) => c[0] as { type?: string; agentId?: string; error?: string; message?: { content?: string } })
    .filter((e) => e.agentId === AGENT && (e.type === 'chat:error' || e.type === 'chat:message'))
    .map((e) => (e.type === 'chat:error' ? e.error ?? '' : e.message?.content ?? ''));
}
const notices = (): string[] => broadcastSpy.mock.calls.map((c) => c[0] as { type?: string; agentId?: string; error?: string })
  .filter((e) => e.type === 'chat:error' && e.agentId === AGENT).map((e) => e.error ?? '');
const status = (): string => (db().prepare('SELECT status FROM agents WHERE id = ?').get(AGENT) as { status: string }).status;
const ask = (): string => (db().prepare(`SELECT state FROM work WHERE kind = 'ask' AND root_id = 'msg-user-1'`).get() as { state: string }).state;

/** The honest stop, in the owner's terms. */
function expectAnHonestStop(cause: RegExp): void {
  const saw = ownerSaw();
  expect(saw.some((t) => cause.test(t)), `the owner reads the true cause; saw: ${JSON.stringify(saw)}`).toBe(true);
  expect(saw.filter((t) => /Healer/.test(t)), 'no Healer text').toEqual([]);
  expect(status(), 'the agent is not shown as errored').not.toBe('error');
  expect(onAgentInjuredSpy, 'the Healer is not called').not.toHaveBeenCalled();
  expect(recordErrorMock, 'not counted as an error').not.toHaveBeenCalled();
}

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll } from 'vitest';
import { checkBudget } from '../../../costs/budget.js';
import { contextWindowPolicy, SystemPromptTooLargeError } from '../../../memory/budget.js';
import { reportStarvedWindow } from '../../../memory/window-starvation-card.js';
import * as coldImport2 from '../../../memory/window-starvation-card.js';
import { standingOwnerNotices } from '../../../healer/owner-notice-kinds.js';
import { noteModelsChanged, releaseClearedBudgetStops } from '../honest-stop-lock.js';
import { costsRouter } from '../../../gateway/routes/costs.js';
import { kickMemoryRecheck, backgroundChecksSettled } from '../../../scheduler/background-checks.js';
import { upkeepSettled } from '../../../services/ollama-upkeep.js';
import * as coldImport1 from '../../../costs/tracker.js';
import * as coldImport3 from '../honest-stop-notes.js';

// ── The free models' endpoints: one that answers, one that is down (a port nothing listens on) ──
const FREE_ANSWER = 'The north dock is open today; the free model answered.';
let answering: http.Server;
let answeringUrl = '';
let downUrl = '';
beforeAll(async () => {
  answering = http.createServer((req, res) => {
    req.on('data', () => undefined);
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ message: { role: 'assistant', content: FREE_ANSWER } })}\n`);
      res.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 20, eval_count: 9 })}\n`);
    });
  });
  await new Promise<void>((r) => answering.listen(0, '127.0.0.1', r));
  answeringUrl = `http://127.0.0.1:${(answering.address() as AddressInfo).port}`;
  const dead = http.createServer();
  await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
  downUrl = `http://127.0.0.1:${(dead.address() as AddressInfo).port}`;
  await new Promise<void>((r) => dead.close(() => r()));
});
afterAll(async () => { await new Promise<void>((r) => answering.close(() => r())); });

/** A free (explicit 0/0) local model on its own provider. */
function addFreeModel(id: string, name: string, baseUrl: string): void {
  db().prepare(`INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES (?, ?, 'ollama', ?, 'none', 1)`).run(`p-${id}`, name, baseUrl);
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, input_cost_per_m, output_cost_per_m)
    VALUES (?, ?, ?, ?, '["text","tools"]', 64000, 4096, 1, 0, 0)`).run(id, `p-${id}`, name, id);
}
const chatNotes = (): string[] =>
  (db().prepare(`SELECT content FROM messages WHERE agent_id = ? AND role = 'system' AND content LIKE '%instead.%'`).all(AGENT) as Array<{ content: string }>)
    .map((r) => r.content);
const lastAssistant = (): string | undefined =>
  (db().prepare(`SELECT content FROM messages WHERE agent_id = ? AND role = 'assistant' ORDER BY seq DESC LIMIT 1`).get(AGENT) as { content: string } | undefined)?.content;
const walledCall = (purpose?: string): Promise<unknown> => realModel.callModel!({
  agentId: AGENT, modelId: 'test-model', messages: [{ role: 'user', content: 'Is the north dock open today?' }],
  systemPrompt: 'You are Dock Desk.', tools: false, ...(purpose ? { purpose } : {}),
});

describe('t149 F5 — an auto agent whose every routed model is too small is the same honest stop as a pinned one', () => {
  /** Every tier on the one model that is too small; the assembler refuses as it does (memory/assembler.ts). */
  async function everyTierTooSmall(): Promise<void> {
    db().prepare(`UPDATE agents SET model_id = 'auto' WHERE id = ?`).run(AGENT);
    db().prepare('DELETE FROM router_tier_models').run();
    const tier = db().prepare('INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, 0)');
    for (const t of ['light', 'standard', 'heavy']) tier.run(t, 'm-tiny');
    toolPayload.tokens = 60_000;
    assembleContextMock.mockImplementation(async () => {
      const policy = contextWindowPolicy(64_000, { toolPayloadTokens: 60_000, maxOutputTokens: 4_096 });
      reportStarvedWindow(AGENT, 65_000, policy);
      throw new SystemPromptTooLargeError(65_000, policy);
    });
  }

  it('the agent is parked with the true cause and the card, once: not errored, no Healer', async () => {
    await everyTierTooSmall();
    await runV2Turn(AGENT);
    expectAnHonestStop(/cannot hold a conversation/i);
    expect(status()).toBe('paused');
    const texts = sendAlertSpy.mock.calls.map((c) => c[0] as string);
    expect(texts, 'one text').toHaveLength(1);
    expect(texts[0]).toMatch(/Dock Desk can't run on automatic model choice.*Router tab/i);   // N42 fix round 1: the router's words
    expect(standingOwnerNotices().map((c) => c.words), 'the card carries the very words that were texted').toEqual([texts[0]]);
    expect(ask(), 'the message is kept, still the owner\'s open ask').toBe('open');
  });

  it('v3.5 text wave (t257 parked): the notice in the agent\'s own chat and its last_error name the router window, never "pick a bigger model"', async () => {
    await everyTierTooSmall();
    await runV2Turn(AGENT);
    const notice = (db().prepare(`SELECT content FROM messages WHERE agent_id = ? AND content LIKE '[System (platform notice):%'`).all(AGENT) as Array<{ content: string }>).map((r) => r.content);
    const lastError = (db().prepare('SELECT last_error FROM agents WHERE id = ?').get(AGENT) as { last_error: string }).last_error;
    expect(notice).toHaveLength(1);
    for (const t of [notice[0], lastError]) {
      expect(t).toMatch(/on automatic model choice it runs at the router's one .* window/);
      expect(t).not.toMatch(/Pick a bigger model for this agent/);
    }
    expect(lastError.startsWith('[no_model_fits] ')).toBe(true);
  });

  // v3.5 N42 (the owner's design): every automatic pick runs at ONE router window, the smallest tier
  // model's, so the tiny model is lifted only by taking it off the router (or raising it): a roomy model
  // on ONE tier beside it leaves the window where it was.
  it('v3.5 N42: the tiny model is taken off the router for a model that holds it: the agent is released and answers; the card ends', async () => {
    await everyTierTooSmall();
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    // Every tier is pointed at a roomy model — what the router route does, then asks the lock to look again.
    db().prepare(`UPDATE router_tier_models SET model_id = 'test-model'`).run();
    handleMessageSpy.mockClear();
    await noteModelsChanged();
    expect(status()).toBe('idle');
    expect(handleMessageSpy.mock.calls.map((c) => c[0])).toContain(AGENT);
    expect(standingOwnerNotices(), 'the card ends with the lock').toEqual([]);
  });

  it('CONTROL: the same refusal for an auto agent whose router window DOES hold it is not parked (it stays on the error path)', async () => {
    await everyTierTooSmall();
    db().prepare(`UPDATE router_tier_models SET model_id = 'test-model'`).run();   // N42: the smallest router model holds it
    await runV2Turn(AGENT);
    expect(status()).not.toBe('paused');
    expect(onAgentInjuredSpy).toHaveBeenCalled();
  });
});

describe('t149 F6 — the money wall\'s redirect to a free model', () => {
  beforeEach(() => { noFreeModel(); budget(1.00, 2.00); });

  it('is announced once per message however many walled calls the message makes, and only about the turn\'s own call', async () => {
    addFreeModel('m-free-a', 'Free A', answeringUrl);
    await walledCall('agent_turn');
    await walledCall('agent_turn');
    await walledCall();                 // an engine utility dial (no purpose): never announced
    expect(chatNotes(), 'one note for this message').toHaveLength(1);
    expect(chatNotes()[0]).toMatch(/Daily budget reached.*Using Free A \(free\) instead\./);
    // A NEW message from the owner is a new announcement.
    insertMessage({ id: 'msg-user-2', agentId: AGENT, role: 'user', content: 'And the south dock?', turnNumber: 2, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-desk' });
    await walledCall('agent_turn');
    expect(chatNotes(), 'a second message, a second note').toHaveLength(2);
  });

  it('is not announced when the free model does not answer: the turn is an honest budget stop, told once — never the error path', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    await runV2Turn(AGENT);
    expect(chatNotes(), 'nothing was announced for a model that never answered').toEqual([]);
    expectAnHonestStop(/spending limit/i);
    expect(status()).toBe('paused');
    expect(ask(), 'the owner\'s message is kept').toBe('open');
    expect(notices().length, 'told once').toBe(1);
    expect(sendAlertSpy.mock.calls.filter((c) => /unexpected error/i.test(String(c[0]))), 'no error texts').toEqual([]);
  });

  it('walks on to the next free model: the first is down, the second answers, and that one is named', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    addFreeModel('m-free-b', 'Free B', answeringUrl);
    await runV2Turn(AGENT);
    expect(lastAssistant()).toBe(FREE_ANSWER);
    expect(status()).not.toBe('paused');
    expect(chatNotes()).toHaveLength(1);
    expect(chatNotes()[0]).toMatch(/Using Free B \(free\) instead\./);
    expect(onAgentInjuredSpy).not.toHaveBeenCalled();
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// t149 ROUND 3 (R-V333-18, revised) — THE FREE FALLBACK DID NOT ANSWER IS AN HONEST STOP FOR AN AUTO
// AGENT TOO, AND ITS PARK IS RELEASED ONLY BY REAL EVENTS OR A PERSON.
//
// An auto agent under the spending limit has its paid models turned away by the router, which offers
// the free models directly (no wall, so no redirect): when they all fail, the ladder ends on a
// transport error and the turn took the error path. The ladder now says what is true (the limit, and
// no free model answered) with the same stop the pinned agent's redirect raises. The park records WHY
// in its own tag (`[free_down]`); the 30-second tick cannot release it (a free model "existing" is not
// the question — a pinned agent's limit check does not either); a limit change, the window turning
// over, or a model/tier change does, and so does a person's message: the redirect is tried once more.
// ════════════════════════════════════════════════════════════════════════════════
describe('t149 round 3 — a park for "the free fallback did not answer"', () => {
  /** Every call is REAL (the wall, the ollama transport against the stubs), like a user's box. */
  beforeEach(() => {
    callModelSpy.mockImplementation((p: unknown) => realModel.callModel!(p));
    inTheBand = false;
    db().prepare(`UPDATE models SET is_enabled = 0 WHERE id = 'm-tiny'`).run();
    budget(1.00, 2.00);
  });
  let inTheBand = false;   // a clause that chose its own spend
  const lastError = (): string => (db().prepare('SELECT last_error FROM agents WHERE id = ?').get(AGENT) as { last_error: string | null }).last_error ?? '';
  /** An auto agent is offered a free model only while spend is still under the line (over it, the router
   *  turns every model away, a free one too, and the stop is the plain one): the paid estimates cross it. */
  const spendIs = async (usd: number): Promise<void> => {
    db().prepare(`UPDATE cost_records SET cost_usd = ? WHERE id = 'spent-today'`).run(usd);
    coldImport1.invalidateDailySpendCache();
  };
  const autoWithFreeInLight = async (...free: string[]): Promise<void> => {
    if (!inTheBand) await spendIs(0.999);
    db().prepare(`UPDATE agents SET model_id = 'auto' WHERE id = ?`).run(AGENT);
    db().prepare(`DELETE FROM router_tier_models WHERE tier_id = 'light'`).run();
    free.forEach((id, i) => db().prepare(`INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('light', ?, ?)`).run(id, i));
  };
  const personMessages = async (id: string): Promise<void> => {
    insertMessage({ id, agentId: AGENT, role: 'user', content: 'Is the south dock open?', turnNumber: 9, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-desk',
      inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) });
    coldImport3.noteWaitingOfParked(AGENT);   // what runtime.handleMessage does for a paused agent
    await runV2Turn(AGENT);
  };
  const noteFor = (message: string): number => (db().prepare(`SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND id = ?`).get(AGENT, `park-note:${message}`) as { n: number }).n;
  const ticks = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) await releaseClearedBudgetStops();
  };

  it('an AUTO agent whose every free model is down is parked as an honest stop: told once, no error texts, no Healer; the tick never releases it', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    await autoWithFreeInLight('m-free-a');
    await runV2Turn(AGENT);
    expectAnHonestStop(/spending limit/i);
    expect(status()).toBe('paused');
    expect(lastError()).toMatch(/^\[budget_stop\] \[free_down\] /);
    expect(notices().length, 'told once').toBe(1);
    expect(ask(), 'the message is kept').toBe('open');
    handleMessageSpy.mockClear();
    await ticks(4);
    expect(status(), 'a free model existing is not a reason to release it').toBe('paused');
    expect(handleMessageSpy).not.toHaveBeenCalled();
  });

  it('a person\'s message with the free model still down: one note for that message, still parked, nothing told again', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    await autoWithFreeInLight('m-free-a');
    await runV2Turn(AGENT);
    expect(notices().length).toBe(1);
    await personMessages('msg-user-2');
    expect(status()).toBe('paused');
    expect(noteFor('msg-user-2'), 'one note, for the new message').toBe(1);
    expect(notices().length, 'no second toast').toBe(1);
    expect(onAgentInjuredSpy).not.toHaveBeenCalled();
    await personMessages('msg-user-3');
    expect(noteFor('msg-user-3'), 'one note per message').toBe(1);
    expect(noteFor('msg-user-2'), 'and the first is not repeated').toBe(1);
    expect(status()).toBe('paused');
  });

  it('a person\'s message after the free model has come back: the park is released, the message is answered', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    await autoWithFreeInLight('m-free-a');
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    db().prepare(`UPDATE providers SET base_url = ? WHERE id = 'p-m-free-a'`).run(answeringUrl);
    await ticks(3);
    expect(status(), 'nobody asked: still parked').toBe('paused');
    await personMessages('msg-user-2');
    expect(status()).not.toBe('paused');
    expect(lastAssistant()).toBe(FREE_ANSWER);
    expect(lastError()).not.toMatch(/free_down/);
  });

  const tick = async (): Promise<void> => { kickMemoryRecheck(); await backgroundChecksSettled(); };
  /** An Ollama answering on `url` while `during` runs. */
  async function withOllamaOn(url: string, during: () => Promise<void>): Promise<void> {
    const back = http.createServer((_req, res) => res.end(JSON.stringify({ models: [] })));
    await new Promise<void>((r) => back.listen(Number(new URL(url).port), '127.0.0.1', r));
    try {
      await during();
    } finally {
      await upkeepSettled();
      back.closeAllConnections();
      await new Promise<void>((r) => back.close(() => r()));
    }
  }
  /** After a release the free model still fails, with Ollama up: parked again, and the ticks leave it so. */
  async function parksAgainAndStays(): Promise<void> {
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    handleMessageSpy.mockClear();
    await tick();
    await tick();
    expect(status(), 'up all along: nothing came back').toBe('paused');
    expect(handleMessageSpy).not.toHaveBeenCalled();
  }

  it('an Ollama that comes back releases the park by itself on the scheduler\'s tick, once; an Ollama that was up all along releases nothing', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    await autoWithFreeInLight('m-free-a');
    await runV2Turn(AGENT);
    handleMessageSpy.mockClear();
    await tick();
    expect(status(), 'still down').toBe('paused');
    await withOllamaOn(downUrl, async () => {
      await tick();
      expect(status()).toBe('idle');
      expect(handleMessageSpy.mock.calls.map((c) => c[0])).toEqual([AGENT]);
      await parksAgainAndStays();
    });
  });

  it('a park whose Ollama already answers at the first check (a restart) is released once', async () => {
    const free = http.createServer();   // an address this process has never checked
    await new Promise<void>((r) => free.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(free.address() as AddressInfo).port}`;
    await new Promise<void>((r) => free.close(() => r()));
    addFreeModel('m-free-a', 'Free A', url);
    await autoWithFreeInLight('m-free-a');
    await runV2Turn(AGENT);
    handleMessageSpy.mockClear();
    await withOllamaOn(url, async () => {
      await tick();
      expect(status()).toBe('idle');
      expect(handleMessageSpy.mock.calls.map((c) => c[0])).toEqual([AGENT]);
      await parksAgainAndStays();
    });
  });

  it('a PINNED agent parked by a dead free model is held the same way, and a raised limit releases it (a real event)', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    await runV2Turn(AGENT);
    expect(lastError()).toMatch(/^\[budget_stop\] \[free_down\] /);
    await ticks(3);
    expect(status()).toBe('paused');
    handleMessageSpy.mockClear();
    await costsRouter.request('/budget/global', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limitUsd: 10 }) });
    expect(status()).toBe('idle');
    expect(handleMessageSpy.mock.calls.map((c) => c[0])).toContain(AGENT);
  });

  it('a model or tier change releases it for a fresh try (the free set changed)', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    await autoWithFreeInLight('m-free-a');
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    addFreeModel('m-free-b', 'Free B', answeringUrl);
    handleMessageSpy.mockClear();
    await noteModelsChanged();
    expect(status()).toBe('idle');
    expect(handleMessageSpy.mock.calls.map((c) => c[0])).toContain(AGENT);
  });

  it('round 4: an auto agent parked in the band where the wall would still let a call through (spend + 0.01 <= limit < spend + the router\'s estimate): several ticks never release it, wake it or re-tell it', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    inTheBand = true;
    await spendIs(0.985);   // limit 1.00: the wall's 0.01 passes (0.995), the paid model's 0.021 estimate does not (1.006)
    await autoWithFreeInLight('m-free-a');
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    expect(lastError()).toMatch(/^\[budget_stop\] \[free_down\] /);
    const told = notices().length;
    handleMessageSpy.mockClear();
    await ticks(5);
    expect(status(), 'the park was made on the router\'s number and is lifted on the same one').toBe('paused');
    expect(lastError()).toMatch(/free_down/);
    expect(handleMessageSpy, 'nothing woke it').not.toHaveBeenCalled();
    expect(notices().length, 'nothing was told again').toBe(told);
    // The limit really moving still lifts it.
    await costsRouter.request('/budget/global', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limitUsd: 10 }) });
    expect(status()).toBe('idle');
  });

  it('CONTROL: an auto agent with one free model UP is not parked, and a plain budget stop (no free model exists) is NOT a free-down park', async () => {
    addFreeModel('m-free-a', 'Free A', downUrl);
    addFreeModel('m-free-b', 'Free B', answeringUrl);
    await autoWithFreeInLight('m-free-a', 'm-free-b');
    await runV2Turn(AGENT);
    expect(status()).not.toBe('paused');
    expect(lastAssistant()).toBe(FREE_ANSWER);
    expect(onAgentInjuredSpy).not.toHaveBeenCalled();
    // And with no free model at all the park is the plain budget stop, with no free-down marker.
    db().prepare(`UPDATE models SET is_enabled = 0 WHERE id IN ('m-free-a', 'm-free-b')`).run();
    db().prepare(`UPDATE agents SET model_id = 'test-model' WHERE id = ?`).run(AGENT);
    insertMessage({ id: 'msg-user-4', agentId: AGENT, role: 'user', content: 'Again?', turnNumber: 9, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-desk', inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) });
    await runV2Turn(AGENT);
    expect(lastError()).toMatch(/^\[budget_stop\] /);
    expect(lastError()).not.toMatch(/free_down/);
  });
});
