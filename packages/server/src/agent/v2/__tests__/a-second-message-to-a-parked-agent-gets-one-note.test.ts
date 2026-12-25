// ════════════════════════════════════════════════════════════════════════════════
// t152 (v3.3.3 walks round 2) — step 17: A SECOND MESSAGE TO A PARKED AGENT WRITES ONE NOTE, NOT TWO.
//
// The park's own notice answers the FIRST message (honest-stop.ts). t148 round 5 then answers every
// later message with one "Heads up" row (honest-stop-notes.ts). But the first message's notice kept no
// record that it had answered that message, so when the second message arrived the writer found the first
// still waiting and wrote it a "Heads up" too: two identical rows in the same second. The park notice now
// carries the message's own row id (`park-note:<message>`), so "this message was answered" is one fact.
//
// THE DOOR: `runV2Turn` on the real migration chain, the real budget wall and the real recovery cascade.
// ════════════════════════════════════════════════════════════════════════════════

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

/** Everything the owner was shown about this agent: chat rows broadcast and notices. */
function ownerSaw(): string[] {
  return broadcastSpy.mock.calls.map((c) => c[0] as { type?: string; agentId?: string; error?: string; message?: { content?: string } })
    .filter((e) => e.agentId === AGENT && (e.type === 'chat:error' || e.type === 'chat:message'))
    .map((e) => (e.type === 'chat:error' ? e.error ?? '' : e.message?.content ?? ''));
}
const notices = (): string[] => broadcastSpy.mock.calls.map((c) => c[0] as { type?: string; agentId?: string; error?: string })
  .filter((e) => e.type === 'chat:error' && e.agentId === AGENT).map((e) => e.error ?? '');

import { OWNER_ALERT_HEADS_UP_PREFIX } from '@dojo/shared';
import { checkBudget } from '../../../costs/budget.js';
import * as coldImport1 from '../../../costs/tracker.js';
import * as coldImport2 from '../../../memory/window-starvation-card.js';

const headsUps = (): Array<{ id: string; content: string }> =>
  db().prepare(`SELECT id, content FROM messages WHERE agent_id = ? AND role = 'system' AND content LIKE ? ORDER BY rowid`)
    .all(AGENT, `${OWNER_ALERT_HEADS_UP_PREFIX}%`) as Array<{ id: string; content: string }>;
const parkRows = (): Array<{ id: string; conversation_id: string | null }> =>
  db().prepare(`SELECT id, conversation_id FROM messages WHERE agent_id = ? AND id LIKE 'park-note:%' ORDER BY rowid`)
    .all(AGENT) as Array<{ id: string; conversation_id: string | null }>;
const arrives = (id: string): void => {
  insertMessage({
    id, agentId: AGENT, role: 'user', content: 'And the south dock?', turnNumber: 2, channel: 'dashboard', senderId: 'owner',
    conversationId: 'conv-desk', inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  });
};

describe('t152 step 17 — each message to a parked agent is told the stop once', () => {
  it('the first message is told by the park notice, the second by ONE Heads-up of its own: no Heads-up for the first', async () => {
    noFreeModel();
    budget(1.00, 2.00);
    await runV2Turn(AGENT);
    expect(headsUps(), 'the first message is answered by the park notice, not by a Heads-up as well').toEqual([]);
    arrives('msg-user-2');
    await runV2Turn(AGENT);   // the turn its arrival woke: the same stop
    const lines = headsUps();
    expect(lines.map((l) => l.id), 'exactly one Heads-up, for the new message').toEqual(['park-note:msg-user-2']);
    expect(parkRows().map((r) => r.id), 'one row per message, however it was told').toEqual(['park-note:msg-user-1', 'park-note:msg-user-2']);
    expect(parkRows().every((r) => r.conversation_id === 'conv-desk'), 'each in the conversation it asked in').toBe(true);
    await runV2Turn(AGENT);   // woken again: nothing more
    expect(parkRows()).toHaveLength(2);
  });

  it('a third message adds exactly one more; the earlier ones are never repeated', async () => {
    noFreeModel();
    budget(1.00, 2.00);
    await runV2Turn(AGENT);
    arrives('msg-user-2'); await runV2Turn(AGENT);
    arrives('msg-user-3'); await runV2Turn(AGENT);
    expect(headsUps().map((l) => l.id)).toEqual(['park-note:msg-user-2', 'park-note:msg-user-3']);
  });

  it('control: a re-park for a message that already has a Heads-up still tells the owner (the notice is not swallowed)', async () => {
    noFreeModel();
    budget(1.00, 2.00);
    await runV2Turn(AGENT);
    db().prepare(`DELETE FROM messages WHERE id = 'park-note:msg-user-1'`).run();
    db().prepare(`INSERT INTO messages (id, agent_id, role, content, conversation_id) VALUES ('park-note:msg-user-1', ?, 'system', ?, 'conv-desk')`).run(AGENT, `${OWNER_ALERT_HEADS_UP_PREFIX} earlier park`);
    db().prepare(`UPDATE agents SET status = 'idle', last_error = NULL WHERE id = ?`).run(AGENT);
    const before = notices().length;
    await runV2Turn(AGENT);   // a fresh park (the old lock is gone), the same waiting message
    expect(notices().length, 'the new park is told once').toBe(before + 1);
    expect(ownerSaw().filter((t) => /platform notice/.test(t)).length, 'and the notice reached the chat').toBeGreaterThanOrEqual(2);
  });
});
