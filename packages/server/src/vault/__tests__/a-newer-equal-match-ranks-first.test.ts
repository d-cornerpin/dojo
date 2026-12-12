// ════════════════════════════════════════════════════════════════════════════════════════
// A meaning search's ranking: two matches equal to two decimals are equals for an answer, and the
// NEWER one comes first. The duplicate check keeps its own rule (the OLDEST entry is the one to
// correct), driven through `findNearDuplicateEntry` here.
//
// Similarity is exact: the query vector is [1, 0] and a stored vector [s, sqrt(1 - s*s)] scores s.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
// `findNearDuplicateEntry` embeds its own content; the search cases pass `queryEmbedding` and never embed.
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: vi.fn(async () => new Float32Array([1, 0])),
  isEmbeddingBackendUnavailable: () => false,
  warnEmbeddingBackendAbsentOnce: () => undefined,
  queueEmbedding: vi.fn(),
}));

import { runMigrations } from '../../db/migrations.js';
import { semanticSearch, findNearDuplicateEntry } from '../store.js';
import { vectorSearch } from '../../memory/vector-search.js';
import { embeddingModelKey } from '../../memory/embedding-model.js';

const AGENT = 'agent-rank';
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-rank-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Rank', 'idle')").run(AGENT);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'rank-embedder' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const db = (): Database.Database => mockDb.current!;

/** A two-dimension vector scoring exactly `similarity` against the query [1, 0]. */
function vecOf(similarity: number): Buffer {
  return Buffer.from(new Float32Array([similarity, Math.sqrt(1 - similarity * similarity)]).buffer);
}

/** One vault entry whose vector scores exactly `similarity` against the query [1, 0]. */
function seedEntry(id: string, similarity: number): void {
  db().prepare(`INSERT INTO vault_entries (id, agent_id, type, content, embedding, embedding_model, created_at, updated_at)
                VALUES (?, ?, 'fact', ?, ?, ?, datetime('now'), datetime('now'))`)
    .run(id, AGENT, `entry ${id}`, vecOf(similarity), embeddingModelKey());
}

/** One conversation memory whose vector scores exactly `similarity` against the query [1, 0]. */
function seedMessage(id: string, similarity: number): void {
  db().prepare("INSERT INTO messages (id, agent_id, role, lane, content) VALUES (?, ?, 'user', 'owner', ?)")
    .run(id, AGENT, `a message about ${id}`);
  db().prepare(`INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
                VALUES (?, 'message', ?, ?, ?, ?, 2, ?, datetime('now'))`)
    .run(`emb-${id}`, id, AGENT, `preview ${id}`, vecOf(similarity), embeddingModelKey());
}

const QUERY = new Float32Array([1, 0]);

describe('a newer equal match ranks first', () => {
  it('two entries equal to two decimals come back newest first', async () => {
    seedEntry('older', 0.814);
    seedEntry('newer', 0.811);
    const found = await semanticSearch('a question', { agentId: AGENT, queryEmbedding: QUERY });
    expect(found.map((e) => e.id)).toEqual(['newer', 'older']);
  });

  it('a genuinely better match still comes first, older or newer', async () => {
    seedEntry('older', 0.85);
    seedEntry('newer', 0.80);
    const found = await semanticSearch('a question', { agentId: AGENT, queryEmbedding: QUERY });
    expect(found.map((e) => e.id)).toEqual(['older', 'newer']);
  });

  it('the duplicate check still returns the OLDER of two equal entries', async () => {
    seedEntry('older', 0.85);
    seedEntry('newer', 0.85);
    const dup = await findNearDuplicateEntry('an entry the same', AGENT);
    expect(dup?.id).toBe('older');
  });
});

describe('a newer equal match ranks first among conversation memories', () => {
  it('two messages equal to two decimals come back newest first', async () => {
    seedMessage('older', 0.814);
    seedMessage('newer', 0.811);
    const found = await vectorSearch('a question', AGENT, { queryEmbedding: QUERY });
    expect(found.map((m) => m.sourceId)).toEqual(['newer', 'older']);
  });

  it('a genuinely better match still comes first, older or newer', async () => {
    seedMessage('older', 0.85);
    seedMessage('newer', 0.80);
    const found = await vectorSearch('a question', AGENT, { queryEmbedding: QUERY });
    expect(found.map((m) => m.sourceId)).toEqual(['older', 'newer']);
  });

  it('a hit still carries exactly the five fields it always did', async () => {
    seedMessage('older', 0.814);
    seedMessage('newer', 0.811);
    const found = await vectorSearch('a question', AGENT, { queryEmbedding: QUERY });
    expect(found).toHaveLength(2);
    for (const hit of found) {
      expect(Object.keys(hit).sort()).toEqual(['agentId', 'preview', 'similarity', 'sourceId', 'sourceType']);
    }
  });
});