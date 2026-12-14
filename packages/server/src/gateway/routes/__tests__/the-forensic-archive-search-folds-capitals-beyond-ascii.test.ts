// The owner's Forensic-tab search must find a fact in an unread archive even when SQLite's LIKE
// cannot fold the case of letters beyond ASCII: the narrowing must never drop a row the real
// case-insensitive match in JavaScript would keep.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../memory/embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  isEmbeddingBackendUnavailable: () => false,
  warnEmbeddingBackendAbsentOnce: () => { /* not exercised */ },
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
  getEmbeddingStatus: () => ({}),
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/summarize.js', () => ({
  generateSummary: async () => ({ ok: true, text: 'A model summary of those rows.', tokenCount: 7 }),
}));

import { runMigrations } from '../../../db/migrations.js';
import { memoryRouter } from '../memory.js';

const AGENT = 'agent-forensic-fold';
const ARCHIVE = 'archive-fold';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current!.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Helper', 'idle', '{}')").run(AGENT);
  // One unread archive whose single message holds the fact the owner wants to delete.
  mockDb.current!.prepare(`INSERT INTO vault_conversations (id, agent_id, messages, message_count, token_count, earliest_at, latest_at, is_processed, latest_rowid)
                           VALUES (?, ?, ?, ?, ?, '2026-12-01 00:00:00', '2026-12-01 01:00:00', 0, 17)`)
    .run(ARCHIVE, AGENT, JSON.stringify([{ id: 'f-m1', role: 'user', content: 'Der Ärger war groß.', tokenCount: 10 }]), 1, 10);
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

interface SearchBody {
  ok: boolean;
  data: { total: number; hits: Array<{ kind: string; id: string; title: string | null; preview: string; agentId: string | null }> };
}
const search = async (q: string): Promise<SearchBody> => {
  const res = await memoryRouter.request(`/forensic-search?q=${encodeURIComponent(q)}`, {
    method: 'GET',
    headers: { 'content-type': 'application/json' },
  }) as Response;
  return await res.json() as SearchBody;
};

describe('the forensic archive search folds capitals beyond ASCII', () => {
  it('a search for the lower-case umlaut finds the message that holds the capital one', async () => {
    const body = await search('ärger');
    expect(body.ok).toBe(true);
    const archiveHits = body.data.hits.filter((h) => h.kind === 'archive');
    expect(archiveHits).toHaveLength(1);
    expect(archiveHits[0].id).toBe(`${ARCHIVE}:f-m1`);
  });

  it('a search in all capitals also finds it', async () => {
    const body = await search('ÄRGER');
    const archiveHits = body.data.hits.filter((h) => h.kind === 'archive');
    expect(archiveHits).toHaveLength(1);
    expect(archiveHits[0].id).toBe(`${ARCHIVE}:f-m1`);
  });
});
