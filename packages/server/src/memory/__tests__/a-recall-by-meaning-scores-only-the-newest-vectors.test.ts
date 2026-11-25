// A search by meaning ranks over the agent's newest stored vectors only, the same candidate window a text search
// has, so a long-lived box's recall does not score its whole history every turn. The window is shrunk to three here.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
vi.mock('../search-bounds.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), FTS_CANDIDATE_ROWS: 3 }));

import { runMigrations } from '../../db/migrations.js';
import { vectorSearch } from '../vector-search.js';
import { embeddingModelKey } from '../embedding-model.js';

const AGENT = 'agent-v';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'V', 'idle')").run(AGENT);
  for (let i = 0; i < 5; i++) {
    mockDb.current.prepare('INSERT INTO messages (id, agent_id, role, lane, content) VALUES (?, ?, ?, ?, ?)')
      .run(`msg-${i}`, AGENT, 'user', 'owner', `a message about the harbour ledger, number ${i}`);
    mockDb.current.prepare(`INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
                  VALUES (?, 'message', ?, ?, ?, ?, 4, ?, datetime('now'))`)
      .run(`emb-${i}`, `msg-${i}`, AGENT, `preview ${i}`, Buffer.from(new Float32Array([1, 0, 0, 0]).buffer), embeddingModelKey());
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a recall by meaning scores only the newest vectors', () => {
  it('of five equally close messages, only the newest three are candidates', async () => {
    const hits = await vectorSearch('harbour ledger', AGENT, { sourceType: 'message', queryEmbedding: new Float32Array([1, 0, 0, 0]) });
    expect(hits.map((h) => h.sourceId).sort()).toEqual(['msg-2', 'msg-3', 'msg-4']);
  });
});
