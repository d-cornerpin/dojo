// A "[Not yet condensed]" placeholder holds none of the conversation's words, so the owner's delete must remove
// the row entirely through both owner doors; its messages are then owed a summary again.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
  getEmbeddingStatus: () => ({}),
}));
vi.mock('../summarize.js', () => ({
  generateSummary: async () => ({ ok: true, text: 'A model summary of those rows.', tokenCount: 7 }),
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { memoryRouter } from '../../gateway/routes/memory.js';
import { getUnsummarisedRows } from '../store.js';
import { writeUncondensedPlaceholders } from '../out-of-view.js';
import { withLock } from '../../db/with-lock.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';

const AGENT = 'agent-placeholder-delete';
const MODEL = 'model-placeholder-delete';
const db = (): Database.Database => mockDb.current!;

function call(method: string, path: string, body: unknown): Promise<Response> {
  return memoryRouter.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as Promise<Response>;
}

beforeEach(() => {
  __resetSummaryWriterHealthForTests();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p-phd', 'P', 'openai-compatible', 'api_key')").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
                VALUES (?, 'p-phd', 'M', 'm', '["text"]', 32000, 4096, 1)`).run(MODEL);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'Placeholder Desk', ?, 'idle', '{}')").run(AGENT, MODEL);
  for (let i = 1; i <= 6; i++) {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `Ask ${i}: is the ledger balanced?`, turnNumber: i });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: `Reply ${i}: yes, balanced.`, turnNumber: i });
  }
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

/** Cover every stored message with a placeholder note; return its id and the covered message ids. */
async function placeholder(): Promise<{ id: string; messageIds: string[] }> {
  const through = (db().prepare('SELECT MAX(seq) AS s FROM messages WHERE agent_id = ?').get(AGENT) as { s: number }).s;
  await withLock(`compact:${AGENT}`, async () => writeUncondensedPlaceholders(AGENT, through));
  const { id } = db().prepare("SELECT id FROM summaries WHERE agent_id = ? AND kind = 'uncondensed'").get(AGENT) as { id: string };
  const messageIds = (db().prepare('SELECT message_id AS id FROM summary_messages WHERE summary_id = ?').all(id) as Array<{ id: string }>)
    .map((r) => r.id);
  return { id, messageIds };
}

describe('deleting a placeholder note lets its messages be summarised again', () => {
  it('the Delete route removes the row and its messages are owed a summary', async () => {
    const { id, messageIds } = await placeholder();
    const res = await call('DELETE', `/${AGENT}/summary/${id}`, {});
    const body = await res.json() as { ok: boolean };
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(db().prepare('SELECT id FROM summaries WHERE id = ?').get(id)).toBeUndefined();
    const owed = getUnsummarisedRows(AGENT, 1).map((m) => m.id);
    for (const mid of messageIds) expect(owed).toContain(mid);
  });

  it('the forensic purge removes the row and its messages are owed a summary', async () => {
    const { id, messageIds } = await placeholder();
    const { content } = db().prepare('SELECT content FROM summaries WHERE id = ?').get(id) as { content: string };
    const res = await call('POST', '/forensic-purge', { q: content.slice(0, 20), items: [{ kind: 'summary', id }] });
    const body = await res.json() as { ok: boolean; data?: { deleted?: number } };
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data?.deleted).toBe(1);
    expect(db().prepare('SELECT id FROM summaries WHERE id = ?').get(id)).toBeUndefined();
    const owed = getUnsummarisedRows(AGENT, 1).map((m) => m.id);
    for (const mid of messageIds) expect(owed).toContain(mid);
  });
});
