// A search by meaning reads a bounded window of stored vectors: rows with rowid above the floor are
// exactly the scope's newest `candidateRows` vectors, and the scope is the agent's rows, or one kind's
// rows, or the whole table. Below, the search itself is entered: what the window lets it find, and what
// a small window costs an agent whose best matches fell out.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const state = vi.hoisted(() => ({
  candidateRows: 100_000,
  maxBytes: 320 * 1024 * 1024,
  realMaxBytes: 320 * 1024 * 1024,
  warns: [] as Array<{ msg: string; meta: Record<string, unknown> }>,
}));

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
vi.mock('../../logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../logger.js')>();
  return {
    ...actual,
    createLogger: () => ({
      debug: () => undefined,
      info: () => undefined,
      warn: (msg: string, meta?: Record<string, unknown>) => { state.warns.push({ msg, meta: meta ?? {} }); },
      error: () => undefined,
    }),
  };
});
// One case shrinks the window and one shrinks the byte ceiling; the getters keep every other case on the real
// constants.
vi.mock('../search-bounds.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../search-bounds.js')>();
  state.realMaxBytes = actual.CANDIDATE_MAX_BYTES;
  return {
    ...actual,
    get EMBEDDING_CANDIDATE_ROWS(): number { return state.candidateRows; },
    get CANDIDATE_MAX_BYTES(): number { return state.maxBytes; },
  };
});

import { runMigrations } from '../../db/migrations.js';
import { embeddingScopeWindow } from '../search-bounds.js';
import { vectorSearch } from '../vector-search.js';
import { bySearchRank, cosineSimilarity } from '../../vault/bounded-reads.js';

const AGENT = 'agent-window';
const OTHER = 'agent-window-peer';
const VEC = Buffer.from(new Float32Array([1, 0, 0, 0]).buffer);
const MODEL = 'ollama:nomic-embed-text';

beforeEach(() => {
  state.candidateRows = 100_000;
  state.maxBytes = state.realMaxBytes;
  state.warns.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

const db = (): Database.Database => mockDb.current!;

let nextId = 0;
function insertEmbedding(sourceType: string, agentId: string | null, n: number): void {
  const stmt = db().prepare(`INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
                             VALUES (?, ?, ?, ?, 'p', ?, 4, 'ollama:test-embedder', datetime('now'))`);
  for (let i = 0; i < n; i++) { nextId += 1; stmt.run(`emb-${nextId}`, sourceType, `src-${nextId}`, agentId, VEC); }
}

/** `n` vectors with live sources of one kind, rowids oldest first: source row i, embedding i, vector `vectorAt(i)`. */
function seedVectors(
  prefix: string,
  agentId: string | null,
  sourceType: 'message' | 'technique',
  n: number,
  vectorAt: (i: number) => Float32Array,
): void {
  const d = db();
  const owner = agentId ?? 'anon';
  d.prepare("INSERT OR IGNORE INTO agents (id, name, status, config, classification) VALUES (?, 'main', 'idle', '{}', 'sensei')").run(owner);
  d.transaction(() => {
    if (sourceType === 'message') {
      d.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
                 INSERT INTO messages (id, agent_id, role, lane, content)
                 SELECT '${prefix}-m-' || i, ?, 'user', 'owner', 'status line ' || i FROM n`).run(n, owner);
    } else {
      d.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
                 INSERT INTO techniques (id, name, directory_path)
                 SELECT '${prefix}-t-' || i, 'technique ' || i, '${prefix}-dir' FROM n`).run(n);
    }
    const emb = d.prepare(`INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
                           VALUES (?, ?, ?, ?, 'p', ?, 4, ?, datetime('now'))`);
    for (let i = 1; i <= n; i++) {
      emb.run(`${prefix}-e-${i}`, sourceType, `${prefix}-${sourceType === 'message' ? 'm' : 't'}-${i}`, agentId,
        Buffer.from(vectorAt(i).buffer), MODEL);
    }
  })();
}

describe('a meaning search reads a bounded window of stored vectors', () => {
  it('the window is the agent\'s newest rows: floor sits under the 11th newest, ceiling at the newest', () => {
    insertEmbedding('message', AGENT, 30);
    expect(embeddingScopeWindow(db(), AGENT, undefined, 10)).toEqual({ ceiling: 30, floor: 20 });
  });

  it('another agent\'s 1,000 newer rows do not change that answer', () => {
    insertEmbedding('message', AGENT, 30);
    insertEmbedding('message', OTHER, 1000);
    expect(embeddingScopeWindow(db(), AGENT, undefined, 10)).toEqual({ ceiling: 30, floor: 20 });
  });

  it('an agent with fewer rows than the window has no floor', () => {
    insertEmbedding('message', AGENT, 5);
    expect(embeddingScopeWindow(db(), AGENT, undefined, 10)).toEqual({ ceiling: 5, floor: 0 });
  });

  it('with no agent, the rows of one kind are the scope', () => {
    insertEmbedding('technique', null, 12);
    insertEmbedding('message', null, 5);
    expect(embeddingScopeWindow(db(), undefined, ['technique'], 10)).toEqual({ ceiling: 12, floor: 2 });
  });

  it('with no agent and no kind, the whole table is the scope', () => {
    insertEmbedding('technique', null, 12);
    insertEmbedding('message', null, 5);
    expect(embeddingScopeWindow(db(), undefined, undefined, 10)).toEqual({ ceiling: 17, floor: 7 });
    expect(embeddingScopeWindow(db(), undefined, undefined, 10)).toEqual({ ceiling: 17, floor: 7 });
  });

  it('an empty scope has no ceiling and no floor', () => {
    expect(embeddingScopeWindow(db(), AGENT)).toEqual({ ceiling: 0, floor: 0 });
  });

  it('twelve thousand vectors of one agent come back whole, in the order a full sort gives', async () => {
    const query = new Float32Array([1, 0, 0, 0]);
    seedVectors('w12k', AGENT, 'message', 12_000, (i) => new Float32Array([1, i, 0, 0]));
    const expected = Array.from({ length: 12_000 }, (_, k) => {
      const i = k + 1;
      return { sourceId: `w12k-m-${i}`, similarity: cosineSimilarity(query, new Float32Array([1, i, 0, 0])), rid: i };
    }).sort(bySearchRank);
    const found = await vectorSearch('anything', AGENT, { queryEmbedding: query, minSimilarity: 0, limit: 12_000 });
    expect(found.map((hit) => hit.sourceId)).toEqual(expected.map((hit) => hit.sourceId));
  });

  it("an agent whose rows are the oldest in the table finds them all under 200,000 of a peer's", async () => {
    seedVectors('w300', AGENT, 'message', 300, () => new Float32Array([1, 0, 0, 0]));
    seedVectors('wpeer', OTHER, 'message', 200_000, () => new Float32Array([0, 0, 0, 0]));
    const found = await vectorSearch('anything', AGENT, {
      queryEmbedding: new Float32Array([1, 0, 0, 0]), minSimilarity: 0.3, limit: 300,
    });
    expect(found).toHaveLength(300);
    expect(found.every((hit) => hit.sourceId.startsWith('w300-m-'))).toBe(true);
  });

  it('a search for one kind finds its old rows under 150,000 newer vectors of another kind', async () => {
    seedVectors('wt', null, 'technique', 3, () => new Float32Array([1, 0, 0, 0]));
    seedVectors('wm', null, 'message', 150_000, () => new Float32Array([0, 0, 0, 0]));
    const found = await vectorSearch('anything', undefined, {
      queryEmbedding: new Float32Array([1, 0, 0, 0]), sourceType: 'technique', minSimilarity: 0.3,
    });
    expect(found.map((hit) => hit.sourceId).sort()).toEqual(['wt-t-1', 'wt-t-2', 'wt-t-3']);
  });

  it('with a small window the oldest matches fall out and the search says so', async () => {
    state.candidateRows = 50;
    seedVectors('w50', AGENT, 'message', 80, (i) => (i <= 30
      ? new Float32Array([1, 0, 0, 0])
      : new Float32Array([0.5, Math.sqrt(0.75), 0, 0])));
    const found = await vectorSearch('anything', AGENT, { queryEmbedding: new Float32Array([1, 0, 0, 0]) });
    expect(found).toHaveLength(10);
    expect(found.every((hit) => Number(hit.sourceId.split('-')[2]) > 30)).toBe(true);
    const line = state.warns.find((warn) => warn.meta.subsystem === 'vector-search');
    expect(line).toBeDefined();
    expect(line?.meta.truncated).toBe(true);
    expect(String(line?.meta.reason)).toContain('the newest 50 stored vectors of its scope');
  });

  it('the byte ceiling counts every row the walk reads, not only the ones that matched', async () => {
    state.maxBytes = 5_000 * 16; // one chunk of 4-float vectors
    seedVectors('wbytes', AGENT, 'message', 12_000, (i) => (i <= 1_000
      ? new Float32Array([1, 0, 0, 0])
      : new Float32Array([0, 1, 0, 0])));
    const found = await vectorSearch('anything', AGENT, {
      queryEmbedding: new Float32Array([1, 0, 0, 0]), minSimilarity: 0.3,
    });
    expect(found).toHaveLength(0);
    const line = state.warns.find((warn) => warn.meta.subsystem === 'vector-search');
    expect(line).toBeDefined();
    expect(line?.meta.stoppedBecause).toBe('byte_budget');
  });

  it('a vector whose source is gone and one of another model are never served', async () => {
    seedVectors('wdel', AGENT, 'message', 3, () => new Float32Array([1, 0, 0, 0]));
    db().prepare("UPDATE embeddings SET embedding_model = 'ollama:other-embedder' WHERE id = 'wdel-e-3'").run();
    db().prepare("DELETE FROM messages WHERE id = 'wdel-m-2'").run();
    const found = await vectorSearch('anything', AGENT, { queryEmbedding: new Float32Array([1, 0, 0, 0]) });
    expect(found.map((hit) => hit.sourceId)).toEqual(['wdel-m-1']);
  });

  it('an agent-scoped search with a kind seeks the agent index', async () => {
    seedVectors('wplan', AGENT, 'message', 200, () => new Float32Array([1, 0, 0, 0]));
    seedVectors('wplanpeer', OTHER, 'message', 20_000, () => new Float32Array([1, 0, 0, 0]));
    const prepared: string[] = [];
    const realPrepare = db().prepare.bind(db());
    db().prepare = ((sql: string) => { prepared.push(sql); return realPrepare(sql); }) as typeof realPrepare;
    try {
      await vectorSearch('anything', AGENT, {
        queryEmbedding: new Float32Array([1, 0, 0, 0]), sourceType: 'message', minSimilarity: 0.3,
      });
    } finally {
      db().prepare = realPrepare;
    }
    const chunk = prepared.find((sql) => sql.includes('FROM embeddings') && sql.includes('rowid <= ?'));
    expect(chunk).toBeDefined();
    const plan = realPrepare(`EXPLAIN QUERY PLAN ${chunk}`)
      .all(...Array((chunk as string).split('?').length - 1).fill(1)) as Array<{ detail: string }>;
    expect(plan.some((row) => row.detail.includes('idx_embeddings_agent'))).toBe(true);
  });
});