// At the spending limit an auto-routed agent stays parked while the only free model in the router cannot serve it:
// a park and its release are judged by what the router would really offer and could hold. Through `runV2Turn`.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type Database from 'better-sqlite3';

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
vi.mock('../../../services/presence.js', async () => (await import('./helpers/spied-turn.js')).presenceMock());
vi.mock('../../../router/decide.js', async () => (await import('./helpers/spied-turn.js')).decideMock());
vi.mock('../../../tools/tool-docs.js', async (orig) => (await import('./helpers/spied-turn.js')).toolDocsMock(await orig()));
vi.mock('../../../logger.js', async () => (await import('./helpers/spied-turn.js')).loggerMock());

import {
  mockDb, toolPayload, broadcastSpy, callModelSpy, handleMessageSpy, onAgentInjuredSpy, recordErrorMock,
  sendAlertSpy, assembleContextMock, migratedDb,
} from './helpers/spied-turn.js';

import { runV2Turn } from '../loop.js';
import { stoppedAgents, recoveryRunStreak, pendingWakeups } from '../../shared-state.js';
import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { releaseHonestStops, parkAgent } from '../honest-stop.js';
import { updateRateLimits, clearRateLimits } from '../../../router/rate-limits.js';

const AGENT = 'primary';

function setupTestDb(models: (db: Database.Database) => void, agentModel: string): Database.Database {
  const db = migratedDb(runMigrations);
  mockDb.current = db;
  db.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('test-provider', 'Test', 'anthropic', 'agent-sdk', 1)`).run();
  models(db);
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
    VALUES (?, 'Dock Desk', ?, 'idle', '{}', 'sensei')`).run(AGENT, agentModel);
  db.prepare(`INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at)
    VALUES ('conv-desk', ?, 'dashboard', NULL, 'owner', datetime('now'))`).run(AGENT);
  insertMessage({
    id: 'msg-user-1', agentId: AGENT, role: 'user', content: 'Is the north dock open today?',
    turnNumber: 1, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-desk',
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  });
  return db;
}
function reset(): void {
  for (const s of [broadcastSpy, callModelSpy, handleMessageSpy, onAgentInjuredSpy, recordErrorMock, sendAlertSpy]) s.mockClear();
  callModelSpy.mockReset();
  toolPayload.tokens = 2_000;
  stoppedAgents.clear(); recoveryRunStreak.clear(); pendingWakeups.clear();
}
const db = (): Database.Database => mockDb.current!;
const status = (): string => (db().prepare('SELECT status FROM agents WHERE id = ?').get(AGENT) as { status: string }).status;

beforeEach(() => {
  mockDb.current = setupTestDb((d) => {
    const model = d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, input_cost_per_m, output_cost_per_m)
      VALUES (?, 'test-provider', ?, ?, '["text","tools"]', ?, 4096, 1, ?, ?)`);
    model.run('m-paid', 'Paid', 'paid', 200_000, 3, 15);
    model.run('m-free', 'Free', 'free', 64_000, 0, 0);
    const tier = d.prepare('INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, 0)');
    tier.run('standard', 'm-paid');
    tier.run('light', 'm-free');
    d.prepare(`INSERT OR REPLACE INTO budgets (id, scope, limit_usd, period) VALUES ('global_daily', 'global', 1, 'daily')`).run();
    d.prepare(`INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd)
      VALUES ('spent-today', ?, 'm-paid', 'test-provider', 1000, 1000, 2)`).run(AGENT);
  }, 'auto');
  reset();
  clearRateLimits('m-free');
  assembleContextMock.mockImplementation(async () => ({
    systemPrompt: '<system prompt>',
    messages: [{ role: 'user', content: 'Is the north dock open today?' }] as Array<Record<string, unknown>>,
  }));
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const stopLines = (): number => broadcastSpy.mock.calls.filter((c) => (c[0] as { type?: string }).type === 'chat:error').length;

describe('a free model that cannot serve the agent does not lift the spending stop', () => {
  for (const [what, make] of [
    ['it is rate limited', () => updateRateLimits('m-free', { 'retry-after': '600', 'x-ratelimit-remaining': '0' })],
    ['it cannot use tools', () => db().prepare(`UPDATE models SET capabilities = '["text"]' WHERE id = 'm-free'`).run()],
  ] as Array<[string, () => unknown]>) {
    it(`${what}: parked once, and the clock neither releases nor wakes it`, async () => {
      make();
      await runV2Turn(AGENT);
      expect(status()).toBe('paused');
      const told = stopLines();

      expect(await releaseHonestStops('budget_stop')).toEqual([]);

      expect(status()).toBe('paused');
      expect(handleMessageSpy).not.toHaveBeenCalled();
      expect(stopLines()).toBe(told);
      expect(callModelSpy).not.toHaveBeenCalled();
      expect(onAgentInjuredSpy).not.toHaveBeenCalled();
    });
  }

  // The assembly that refuses a small window is scripted out here, so the park is put on directly.
  it('its window cannot hold the agent: the clock neither releases nor wakes it', async () => {
    toolPayload.tokens = 80_000;
    parkAgent(AGENT, { kind: 'budget_stop', words: 'the limit is reached', budget: null });

    expect(await releaseHonestStops('budget_stop')).toEqual([]);
    expect(handleMessageSpy).not.toHaveBeenCalled();
  });

  it('a free model that can serve it lifts the stop', async () => {
    updateRateLimits('m-free', { 'retry-after': '600', 'x-ratelimit-remaining': '0' });
    await runV2Turn(AGENT);
    clearRateLimits('m-free');

    expect(await releaseHonestStops('budget_stop')).toEqual([AGENT]);
  });
});

describe('a local model with a price typed in Settings costs nothing to the router too', () => {
  it('serves at the limit: nothing is parked, so nothing is released', async () => {
    db().prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('desk-box', 'Desk Box', 'ollama', 'none', 1)`).run();
    db().prepare(`UPDATE models SET provider_id = 'desk-box', input_cost_per_m = 1, output_cost_per_m = 5 WHERE id = 'm-free'`).run();
    callModelSpy.mockImplementation(async () => ({ content: 'Yes, it is.', toolCalls: [], inputTokens: 10, outputTokens: 5, stopReason: 'end_turn' }));

    await runV2Turn(AGENT);

    expect(callModelSpy.mock.calls[0]?.[0]).toMatchObject({ modelId: 'm-free' });
    expect(status()).toBe('idle');
    expect(await releaseHonestStops('budget_stop')).toEqual([]);
  });
});
