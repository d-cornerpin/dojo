// A provider that answers with a server error, or hangs up, is waited out: the request is owed again in a
// minute, then later each time, and nothing is injured, counted toward a pause, or woken at once. Through `runV2Turn`.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type Database from 'better-sqlite3';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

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
  mockDb, toolPayload, broadcastSpy, callModelSpy, handleMessageSpy, onAgentInjuredSpy, recordErrorMock,
  sendAlertSpy, migratedDb, realModel,
} from './helpers/spied-turn.js';

import { runV2Turn } from '../loop.js';
import { nextOwed } from '../owed.js';
import { stoppedAgents, recoveryRunStreak, pendingWakeups } from '../../shared-state.js';
import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { AgentError } from '../../errors.js';
import { classifyProviderError } from '../../provider-error.js';

const AGENT = 'primary';

function setupTestDb(models: (db: Database.Database) => void, agentModel: string, ownerAsks = true): Database.Database {
  const db = migratedDb(runMigrations);
  mockDb.current = db;
  db.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('test-provider', 'Test', 'anthropic', 'agent-sdk', 1)`).run();
  models(db);
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
    VALUES (?, 'Dock Desk', ?, 'idle', '{}', 'sensei')`).run(AGENT, agentModel);
  db.prepare(`INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at)
    VALUES ('conv-desk', ?, 'dashboard', NULL, 'owner', datetime('now'))`).run(AGENT);
  if (ownerAsks) insertMessage({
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

const ask = (): { state: string; due: number | null } =>
  db().prepare(`SELECT state, next_attempt_at AS due FROM work WHERE kind = 'ask' AND root_id = 'msg-user-1'`).get() as { state: string; due: number | null };

/** The model call fails as the model layer raises it. */
function providerFails(raw: unknown): void {
  callModelSpy.mockImplementation(async (p: { agentId: string }) => {
    throw new AgentError('the model call failed', p.agentId, { code: 'MODEL_CALL_FAILED', retryable: true, provider: classifyProviderError(raw) });
  });
}

/** The desk with the owner's question waiting, or with nothing waiting. */
function desk(ownerAsks = true): void {
  mockDb.current = setupTestDb((d) => {
    d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
      VALUES ('test-model', 'test-provider', 'Test Model', 'test-1', '["text","tools"]', 200000, 4096, 1)`).run();
  }, 'test-model', ownerAsks);
}
beforeEach(() => { desk(); reset(); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a short provider failure', () => {
  for (const [what, raw] of [
    ['a server error', { status: 502, message: 'Bad Gateway' }],
    ['a dropped connection', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })],
  ] as const) {
    it(`${what}: the agent stays idle and the request is owed again in a minute`, async () => {
      providerFails(raw);
      const before = Date.now();
      await runV2Turn(AGENT);

      expect(status()).toBe('idle');
      expect(ask().state).toBe('open');
      expect(ask().due! - before).toBeGreaterThanOrEqual(60_000);
      expect(ask().due! - before).toBeLessThan(90_000);
      expect(onAgentInjuredSpy).not.toHaveBeenCalled();
      expect(recordErrorMock).not.toHaveBeenCalled();
      expect(handleMessageSpy).not.toHaveBeenCalled();
      expect(sendAlertSpy).not.toHaveBeenCalled();
    });
  }

  it('failing again doubles the wait, and it gives up in the end', async () => {
    providerFails({ status: 500, message: 'Internal Server Error' });
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      const before = Date.now();
      await runV2Turn(AGENT);
      if (ask().state === 'open') waits.push(Math.round((ask().due! - before) / 60_000));
      db().prepare(`UPDATE work SET next_attempt_at = 0 WHERE kind = 'ask'`).run();
    }

    expect(waits).toEqual([1, 2, 4, 8, 16]);
    expect(ask().state).toBe('blocked');
    expect(recordErrorMock).not.toHaveBeenCalled();
  });

  it('a request from another agent is not served again at once', async () => {
    mockDb.current?.close();
    desk(false);
    db().prepare(`INSERT INTO agents (id, name, status, config, classification) VALUES ('yard', 'Yard Desk', 'idle', '{}', 'ronin')`).run();
    insertMessage({
      id: 'msg-peer-1', agentId: AGENT, role: 'user', content: 'Which dock is open?', sourceAgentId: 'yard',
      a2aThreadId: 'thread-0001', a2aIntent: 'QUESTION',
    });
    providerFails({ status: 502, message: 'Bad Gateway' });
    const before = Date.now();
    await runV2Turn(AGENT);

    const row = db().prepare(`SELECT next_attempt_at AS due FROM messages WHERE id = 'msg-peer-1'`).get() as { due: number };
    expect(row.due - before).toBeGreaterThanOrEqual(60_000);
  });

  it('a helper\'s result is owed again, and taken up once the provider answers', async () => {
    mockDb.current?.close();
    desk(false);
    db().prepare(`INSERT INTO agents (id, name, status, config, classification) VALUES ('yard', 'Yard Desk', 'idle', '{}', 'ronin')`).run();
    insertMessage({
      id: 'msg-result-1', agentId: AGENT, role: 'user', lane: 'a2a', content: '[A2A:DELIVERABLE thread:thread-0001 from:Yard Desk] the north dock is open',
      sourceAgentId: 'yard', a2aThreadId: 'thread-0001', a2aIntent: 'DELIVERABLE', a2aRequiresResponse: true,
    });
    const row = () => db().prepare(`SELECT served_by_turn AS served, next_attempt_at AS due FROM messages WHERE id = 'msg-result-1'`)
      .get() as { served: number | null; due: number | null };
    providerFails({ status: 502, message: 'Bad Gateway' });
    const before = Date.now();
    await runV2Turn(AGENT);
    expect(row().served).toBeNull();
    expect(row().due! - before).toBeGreaterThanOrEqual(60_000);

    expect(nextOwed(AGENT)).toEqual([]);   // not due yet

    db().prepare(`UPDATE messages SET next_attempt_at = 1 WHERE id = 'msg-result-1'`).run();
    callModelSpy.mockReset();
    callModelSpy.mockResolvedValue({ content: 'The north dock is open today.', toolCalls: [], inputTokens: 10, outputTokens: 8, stopReason: 'end_turn' });
    await runV2Turn(AGENT);
    expect(callModelSpy).toHaveBeenCalledTimes(1);
    expect(row().served).not.toBeNull();
    expect(nextOwed(AGENT)).toEqual([]);
  });

  // The provider says half an answer and closes the connection; the error is the one model.ts raises itself.
  for (const [what, type, path, halfAnswer] of [
    ['an OpenAI-compatible provider', 'openai-compatible', '/v1',
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'test-1', choices: [{ index: 0, delta: { role: 'assistant', content: 'The north' }, finish_reason: null }] })}\n\n`],
    ['Ollama', 'ollama', '', `${JSON.stringify({ message: { role: 'assistant', content: 'The north' }, done: false })}\n`],
  ] as const) {
    it(`${what} hangs up mid-answer: waited out like any other drop`, async () => {
      const server = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end(halfAnswer)); });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      db().prepare(`UPDATE providers SET type = ?, auth_type = 'none', base_url = ?`)
        .run(type, `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
      callModelSpy.mockImplementation((p: unknown) => realModel.callModel!(p));
      const before = Date.now();
      try {
        await runV2Turn(AGENT);
      } finally {
        server.closeAllConnections();
        server.close();
      }

      expect(callModelSpy).toHaveBeenCalled();
      expect(status()).toBe('idle');
      expect(ask().state).toBe('open');
      expect(ask().due! - before).toBeGreaterThanOrEqual(60_000);
      expect(onAgentInjuredSpy).not.toHaveBeenCalled();
      expect(recordErrorMock).not.toHaveBeenCalled();
      const exit = db().prepare('SELECT exit_reason AS why FROM turns WHERE agent_id = ? ORDER BY rowid DESC LIMIT 1').get(AGENT) as { why: string } | undefined;
      expect(exit?.why).toBe('provider_error');
    });
  }
});
