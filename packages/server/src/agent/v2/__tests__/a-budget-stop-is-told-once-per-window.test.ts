// ════════════════════════════════════════════════════════════════════════════════════════
// t167 — A BUDGET STOP THAT PARKS AN AGENT IS TOLD TO THE OWNER, ONCE PER BUDGET WINDOW.
//
// The witness (a user's box, the S5 walk): the limit was reached and no free model answered, so
// the engine parked the agent (`budget_stop`). By design it sent NO text for that, "always
// preceded by the budget's own crossing alert" — but that alert had said "90%", so the owner was
// never told the agent stopped or why; the chat line the park writes is the agent's own.
//
// The rule now: the park tells the owner ONCE through the existing owner-notice door
// (`tellOwner`, persisted in `healer_state`) with its card, keyed per BUDGET WINDOW and not
// per agent: ten agents stopping in one window send one text. The next window tells again. The
// no-fit stop is unchanged.
//
// THE DOOR: `runV2Turn` (the engine's real turn entry), the REAL budget wall and router selector,
// the REAL recovery cascade and the REAL owner-notice door.
// ════════════════════════════════════════════════════════════════════════════════════════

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
import { checkBudget } from '../../../costs/budget.js';
import { standingOwnerNotices } from '../../../healer/owner-notice-kinds.js';
/** The standing cards a stop raises (the budget's crossing card is its own). */
const stopCards = (): ReturnType<typeof standingOwnerNotices> => standingOwnerNotices().filter((c) => !c.cardKey.startsWith('budget:'));
import { costsRouter } from '../../../gateway/routes/costs.js';
import { contextWindowPolicy, SystemPromptTooLargeError } from '../../../memory/budget.js';
import * as coldImport1 from '../../../costs/tracker.js';
import * as coldImport2 from '../../../memory/window-starvation-card.js';

const AGENT = 'primary';
const ANSWER = 'Yes, the north dock is open today.';

function setupTestDb(): Database.Database {
  const db = migratedDb(runMigrations);
  mockDb.current = db;
  db.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('test-provider', 'Test', 'anthropic', 'agent-sdk', 1)`).run();
  const model = db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, input_cost_per_m, output_cost_per_m)
    VALUES (?, 'test-provider', ?, ?, '["text","tools"]', ?, 4096, 1, ?, ?)`);
  model.run('test-model', 'Test Model', 'test-1', 200_000, 3, 15);   // priced: the budget wall applies
  model.run('m-tiny', 'Tiny', 'tiny', 8_192, 0, 0);                   // free, and too small for this agent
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
const notices = (): string[] => broadcastSpy.mock.calls.map((c) => c[0] as { type?: string; agentId?: string; error?: string })
  .filter((e) => e.type === 'chat:error' && e.agentId === AGENT).map((e) => e.error ?? '');
const status = (): string => (db().prepare('SELECT status FROM agents WHERE id = ?').get(AGENT) as { status: string }).status;

/** A second agent with its own waiting message, pinned to the same priced model. */
function addAgent(id: string, name: string): void {
  const d = db();
  d.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, ?, 'test-model', 'idle', '{}', 'sensei')`).run(id, name);
  d.prepare(`INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES (?, ?, 'dashboard', NULL, 'owner', datetime('now'))`).run(`conv-${id}`, id);
  insertMessage({
    id: `msg-${id}`, agentId: id, role: 'user', content: 'Is the south dock open today?',
    turnNumber: 1, channel: 'dashboard', senderId: 'owner', conversationId: `conv-${id}`,
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  });
}
const statusOf = (id: string): string => (db().prepare('SELECT status FROM agents WHERE id = ?').get(id) as { status: string }).status;
const texts = (): string[] => sendAlertSpy.mock.calls.map((c) => c[0] as string);

const NO_FIT_WORDS = 'Dock Desk can\'t run: none of its models can hold its instructions and tools. '
  + 'On the Agents page, open Dock Desk and pick a bigger model for it, or give it fewer tools, and it will answer your message.';

/** The warning shape: the day climbed to 99.5% (the crossing alert was only a warning), then the wall stopped the agent. */
const gradual = (): void => budget(1.00, 0.995);

describe('t167 (iii): a budget stop that parks an agent is told once per budget window', () => {
  it('a warning only, then the limit stops an agent with no free model: ONE stop text and ONE card, plain words, no agent named', async () => {
    noFreeModel();
    gradual();
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    // The budget's own crossing alert is the first text (a warning: 99%); the stop is the second.
    expect(texts(), 'the warning and the stop, nothing else').toHaveLength(2);
    expect(texts()[0]).toMatch(/99% of your daily budget/);
    const stop = texts()[1];
    expect(sendAlertSpy.mock.calls[1][1], 'a notice, like every owner notice').toBe('notice');
    expect(stop).toMatch(/limit.*reached/i);
    expect(stop).toMatch(/no free model/i);
    expect(stop).toMatch(/waiting/i);
    expect(stop, 'how to release them').toMatch(/raise the limit.*Ledger/i);
    expect(stop, 'the window turning over also releases them').toMatch(/turns over/i);
    expect(stop, 'no promise that the messages are answered').not.toMatch(/kept and answered/i);
    expect(stop, 'no agent is named').not.toContain('Dock Desk');
    expect(stopCards().map((c) => c.words), 'the card carries the very words that were texted').toEqual([stop]);
    expect(stopCards()[0].severity).toBe('notice');
  });

  it('a SECOND agent stopping in the same window sends nothing and adds no second card', async () => {
    noFreeModel();
    gradual();
    addAgent('second', 'South Desk');
    await runV2Turn(AGENT);
    const before = texts().length;
    expect(before).toBe(2);
    await runV2Turn('second');
    expect(statusOf('second'), 'the second agent is parked too').toBe('paused');
    expect(texts().length, 'no second text for the same window').toBe(before);
    expect(stopCards(), 'one card').toHaveLength(1);
  });

  it('the NEXT window tells again: once the told window has turned over, a new stop texts and the card is the new one', async () => {
    noFreeModel();
    gradual();
    addAgent('second', 'South Desk');
    await runV2Turn(AGENT);
    const first = texts().length;
    // A day and a bit later (the told-at ages with everything else); the limit still stands and a new agent stops.
    db().prepare(`UPDATE healer_state SET at_ms = at_ms - 2 * 86400000 WHERE scope = 'owner_told'`).run();
    await runV2Turn('second');
    expect(texts().length, 'told again for the new window').toBe(first + 1);
    expect(texts()[first]).toMatch(/limit.*reached/i);
    expect(stopCards(), 'one card, not two').toHaveLength(1);
  });

  it('the card ends with the last release; changing the limit is a new window, so a later stop tells again', async () => {
    noFreeModel();
    gradual();
    await runV2Turn(AGENT);
    expect(stopCards()).toHaveLength(1);
    await costsRouter.request('/budget/global', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limitUsd: 10 }) });
    expect(status()).toBe('idle');
    expect(stopCards(), 'the card ends when the stop is lifted').toEqual([]);
    const before = texts().length;
    await costsRouter.request('/budget/global', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limitUsd: 1 }) });
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    expect(texts().slice(before).filter((t) => /waiting/i.test(t)), 'told again').toHaveLength(1);
    expect(stopCards()).toHaveLength(1);
  });

  it('an agent\'s OWN budget reached is its own window: the stop is told (without naming it), as one text and one card', async () => {
    noFreeModel();
    db().prepare(`INSERT OR REPLACE INTO budgets (id, scope, limit_usd, period) VALUES ('global_daily', 'global', 1000, 'daily')`).run();
    db().prepare(`INSERT INTO budgets (id, scope, limit_usd, period) VALUES ('agent_primary', 'agent', 1, 'daily')`).run();
    db().prepare(`INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd)
                  VALUES ('spent-agent', ?, 'test-model', 'test-provider', 1, 1, 0.995)`).run(AGENT);
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    const stops = texts().filter((t) => /waiting/i.test(t));
    expect(stops, 'the stop is told').toHaveLength(1);
    expect(stops[0]).not.toContain('Dock Desk');
    expect(stopCards().map((c) => c.words)).toEqual(stops);
  });
});

describe('t167 amendment: "the limit is reached" is ONE fact, told once per window, whichever door gets there first', () => {
  it('the measured shape (spend already over the limit -> the crossing alert says "reached" -> the stop): exactly ONE text in the window', async () => {
    noFreeModel();
    budget(1.00, 2.00);
    addAgent('second', 'South Desk');
    await runV2Turn(AGENT);
    expect(status()).toBe('paused');
    await runV2Turn('second');
    expect(statusOf('second')).toBe('paused');
    expect(texts(), 'one text for the whole window, however many agents stop').toHaveLength(1);
    expect(texts()[0]).toMatch(/limit reached.*\$2\.00 of your \$1\.00 daily budget.*\$1\.00 over/i);
    expect(stopCards(), 'the crossing alert\'s own card is the card; the stop adds none').toEqual([]);
  });

  it('...and when that window has turned over, a new stop is told again', async () => {
    noFreeModel();
    budget(1.00, 2.00);
    addAgent('second', 'South Desk');
    await runV2Turn(AGENT);
    expect(texts()).toHaveLength(1);
    db().prepare(`UPDATE healer_state SET at_ms = at_ms - 2 * 86400000 WHERE scope = 'owner_told'`).run();
    await runV2Turn('second');
    expect(texts().length, 'the shared record aged out with its window').toBe(2);
    expect(texts()[1]).toMatch(/waiting/i);
  });
});

describe('t167 (iv): the no-fit stop is byte-unchanged', () => {
  it('one text, one card, the very same words, the same lock record and chat line, and the budget door adds nothing to it', async () => {
    db().prepare(`UPDATE agents SET model_id = 'm-tiny' WHERE id = ?`).run(AGENT);
    assembleContextMock.mockImplementation(async () => {
      throw new SystemPromptTooLargeError(9_000, contextWindowPolicy(8_192, { toolPayloadTokens: 2_000, maxOutputTokens: 4_096 }));
    });
    await runV2Turn(AGENT);
    expect(sendAlertSpy.mock.calls).toEqual([[NO_FIT_WORDS, 'notice', { kind: 'broken-agent', agentId: AGENT }]]);   // the agent it is about is told what was texted
    expect(stopCards().map((c) => ({ words: c.words, severity: c.severity }))).toEqual([{ words: NO_FIT_WORDS, severity: 'notice' }]);
    const lastError = (db().prepare('SELECT last_error FROM agents WHERE id = ?').get(AGENT) as { last_error: string }).last_error;
    expect(lastError).toBe('[no_model_fits] None of this agent\'s models can hold its instructions and tools, so its turn was not run. '
      + 'Your message is kept. Pick a bigger model for this agent (or give it fewer tools) and it will answer.');
    expect(notices()).toEqual(['None of this agent\'s models can hold its instructions and tools, so its turn was not run. '
      + 'Your message is kept. Pick a bigger model for this agent (or give it fewer tools) and it will answer.']);
    const owned = db().prepare(`SELECT key FROM healer_state WHERE scope = 'owner_told'`).all();
    expect(owned).toEqual([{ key: `nofit:${AGENT}` }]);
  });
});
