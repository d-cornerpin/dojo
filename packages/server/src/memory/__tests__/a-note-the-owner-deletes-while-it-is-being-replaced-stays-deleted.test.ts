// The owner deletes a placeholder note while the background writer is summarising it: his delete stands. The row
// keeps the purged text, is not a placeholder or kept whole, and the writer's summary is written nowhere.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const SUMMARY = 'Summary: the depot crew logged the seals on crate 7 and filed the manifests.';
const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../embeddings.js', () => ({ generateEmbedding: async () => new Float32Array([1, 0, 0, 0]), queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {} }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
vi.mock('../../vault/archive.js', () => ({ archiveMessagesBeforeCompaction: () => 'archive-1', isDreamerIgnored: () => false, getArchiveHighWaterMark: () => null }));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => {
    const { purgeSummary } = await import('../dag.js');
    const row = mockDb.current!.prepare("SELECT id FROM summaries WHERE kind = 'uncondensed'").get() as { id: string } | undefined;
    if (row) purgeSummary(row.id);
    return { content: SUMMARY, toolCalls: [], usage: {} };
  },
  getContextWindow: () => 32_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { PURGED_SUMMARY_TEXT } from '../dag.js';
import { writeUncondensedPlaceholders, replaceUncondensedPlaceholders } from '../out-of-view.js';
import { withLock } from '../../db/with-lock.js';
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';

const AGENT = 'agent-purge-during-replace';
const WRITER = 'model-purge-during-replace';
const T0 = Date.UTC(2026, 9, 1, 15, 0, 0);
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  __resetBrakesForTests(); __resetSummaryWriterHealthForTests();
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p-pdr', 'Cloud', 'openai-compatible', 'api_key')").run();
  db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
                VALUES (?, 'p-pdr', 'writer', 'Writer', 32000, 4096, '["text","tools"]', 1, 0.1, 0.4)`).run(WRITER);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Depot Reader', 'idle', ?, '{}')").run(AGENT, WRITER);
  for (let t = 1; t <= 6; t++) {
    const ask = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', channel: 'dashboard', turnNumber: t, content: `[u${t}] Check the seal on crate 7.` });
    const reply = insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', turnNumber: t, content: `[a${t}] Seal on crate 7 logged.` });
    db().prepare('UPDATE messages SET created_at = ? WHERE seq = ?').run(T0 + t * 120_000, ask.seq);
    db().prepare('UPDATE messages SET created_at = ? WHERE seq = ?').run(T0 + t * 120_000 + 60_000, reply.seq);
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a note the owner deletes while it is being replaced stays deleted', () => {
  it('keeps the purged text and writes the summary nowhere', async () => {
    const through = (db().prepare("SELECT seq FROM messages WHERE agent_id = ? AND content LIKE '[a3]%'").get(AGENT) as { seq: number }).seq;
    await withLock(`compact:${AGENT}`, async () => writeUncondensedPlaceholders(AGENT, through));
    const { id } = db().prepare("SELECT id FROM summaries WHERE agent_id = ? AND kind = 'uncondensed'").get(AGENT) as { id: string };

    await replaceUncondensedPlaceholders(AGENT);

    const row = db().prepare('SELECT content, kind FROM summaries WHERE id = ?').get(id) as { content: string; kind: string };
    expect(row.content).toBe(PURGED_SUMMARY_TEXT);
    expect(row.kind).not.toBe('uncondensed');
    expect(row.kind).not.toBe('kept_whole');
    expect(db().prepare('SELECT COUNT(*) AS n FROM summaries WHERE content = ?').get(SUMMARY)).toEqual({ n: 0 });
  });
});
