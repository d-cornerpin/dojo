// The Healer and the Dreamer are woken like the project manager: the report is the Dojo's own note, and the woken turn
// and later ones read it whole. It shows in their chat as the Dojo's. Through the real cycles and the real turn.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });
vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/spied-turn.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('../v2/__tests__/helpers/spied-turn.js')).deafSocketMock());
vi.mock('../model.js', async (orig) => (await import('../v2/__tests__/helpers/spied-turn.js')).modelMock(await orig()));
vi.mock('../../techniques/distillation.js', () => ({ runDistillationCycle: vi.fn(async () => undefined) }));

import { mockDb, broadcastSpy, callModelSpy, migratedDb } from '../v2/__tests__/helpers/spied-turn.js';
import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runHealingCycle } from '../../healer/healer-agent.js';
import { runDreamingCycle, markDreamerArchivesProcessed } from '../../vault/maintenance.js';
import { insertMessage, insertEngineEvent } from '../../memory/message-store.js';
import { chatRouter } from '../../gateway/routes/chat.js';
import { getAgentRuntime } from '../runtime.js';
import { activeRuns } from '../shared-state.js';
import { archiveGardenTalk } from '../../vault/__tests__/helpers/dream-world.js';

beforeEach(() => {
  const db = migratedDb(runMigrations);
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
              VALUES ('m', 'p', 'M', 'm', '["tools"]', 200000, 4096, 1)`).run();
  for (const id of ['main', 'healer', 'dreamer']) {
    db.prepare("INSERT INTO agents (id, name, model_id, status, classification, parent_agent, config) VALUES (?, ?, 'm', 'idle', 'sensei', 'main', '{}')").run(id, id);
  }
  db.prepare("INSERT INTO agents (id, name, status, classification, updated_at) VALUES ('h', 'broken helper', 'error', 'apprentice', datetime('now', '-10 minutes'))").run();
  for (const [k, v] of [['primary_agent_id', 'main'], ['healer_agent_id', 'healer'], ['dreamer_agent_id', 'dreamer'],
    ['dreaming_model_id', 'm'], ['healer_mode', 'active'], ['setup_completed', 'true']]) {
    db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(k, v);
  }
  clearPlatformConfigCache();
  callModelSpy.mockReset();
  broadcastSpy.mockClear();
  callModelSpy.mockResolvedValue({ content: 'Read.', toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** The wake's stored row and what the woken agent's model was sent. */
async function woken(agentId: string, intent: string): Promise<{ row: { content: string; lane: string }; sent: string[] }> {
  type Call = { agentId: string; messages: Array<{ content: unknown }> };
  const call = await vi.waitFor(() => {
    const found = callModelSpy.mock.calls.map((c) => c[0] as Call).find((p) => p.agentId === agentId);
    expect(found).toBeDefined();
    return found!;
  }, { timeout: 30_000 });
  const row = mockDb.current!.prepare('SELECT content, lane FROM messages WHERE agent_id = ? AND origin_intent = ?').get(agentId, intent) as { content: string; lane: string };
  const sent = call.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
  return { row, sent };
}

/** The notes from the Dojo in an agent's chat, by their text: as the page loads them, and as it got them live. */
async function dojoNotesInChat(agentId: string): Promise<{ loaded: string[]; live: string[] }> {
  const { data } = await (await chatRouter.request(`/${agentId}/messages`)).json() as { data: Array<{ content: string; origin: { kind: string } }> };
  type Frame = { type: string; agentId: string; message: { role: string; content: string } };
  const frames = broadcastSpy.mock.calls.map((c) => c[0] as Frame).filter((e) => e.type === 'chat:message' && e.agentId === agentId && e.message.role === 'user');
  return { loaded: data.filter((m) => m.origin.kind === 'engine').map((m) => m.content), live: frames.map((e) => e.message.content) };
}

const orders = (): string[] => (mockDb.current!.prepare("SELECT content FROM messages WHERE agent_id = 'dreamer' AND origin_intent = 'dream_cycle' ORDER BY seq")
  .all() as Array<{ content: string }>).map((r) => r.content);

describe('a woken service', () => {
  it('the Healer reads its cycle report whole, as a note from the Dojo, and again when the owner asks about it', async () => {
    await runHealingCycle();
    const { row, sent } = await woken('healer', 'healing_cycle');
    expect(row.content).toContain('broken helper');
    expect(row.content.length).toBeGreaterThan(400);
    expect(sent.some((t) => t.includes(row.content))).toBe(true);
    expect(await dojoNotesInChat('healer')).toEqual({ loaded: [row.content], live: [row.content] });

    await vi.waitFor(() => expect(activeRuns.has('healer')).toBe(false), { timeout: 30_000 });
    callModelSpy.mockClear();
    const question = 'What did your last check find?';
    insertMessage({ agentId: 'healer', role: 'user', content: question, channel: 'dashboard' });
    await getAgentRuntime().handleMessage('healer', question);
    const later = await woken('healer', 'healing_cycle');
    expect(later.sent.some((t) => t.includes(question))).toBe(true);
    expect(later.sent.some((t) => t.includes(row.content))).toBe(true);
    expect(row.lane).toBe('events');
  });

  it('the Dreamer reads its batch whole, as a note from the Dojo', async () => {
    archiveGardenTalk(4);
    await runDreamingCycle();
    const { row, sent } = await woken('dreamer', 'dream_cycle');
    expect(row.content).toContain('DREAM CYCLE');
    expect(row.lane).toBe('events');
    expect(sent.some((t) => t.includes(row.content))).toBe(true);
    expect(await dojoNotesInChat('dreamer')).toEqual({ loaded: [row.content], live: [row.content] });
  });

  it('no other note from the Dojo shows in a chat, the project manager\'s review included', async () => {
    insertEngineEvent({ agentId: 'main', content: 'Tracker review', sourceAgentId: null, originIntent: 'pm_review', work: null });
    expect((await dojoNotesInChat('main')).loaded).toEqual([]);
  });

  it('the next batch, handed over while the Dreamer is still in its turn, gets a turn of its own and is read whole', async () => {
    mockDb.current!.prepare("UPDATE models SET context_window = 64000 WHERE id = 'm'").run();
    for (let i = 0; i < 8; i++) archiveGardenTalk(30);
    callModelSpy.mockImplementationOnce(async () => {
      markDreamerArchivesProcessed('dreamer', 'complete');
      await vi.waitFor(() => expect(orders()).toHaveLength(2));
      return { content: 'Filed.', toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' };
    });
    await runDreamingCycle();
    await vi.waitFor(() => {
      const second = orders()[1];
      const calls = callModelSpy.mock.calls.map((c) => c[0] as { messages: Array<{ content: unknown }> });
      expect(calls.some((p) => p.messages.some((m) => typeof m.content === 'string' && m.content.includes(second)))).toBe(true);
    }, { timeout: 30_000 });
  });
});
