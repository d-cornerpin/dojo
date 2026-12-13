// A personal save is checked for near-duplicates among personal entries only: a squad note of the same agent never
// bounces it. Similarity is exact: the query vector is [1, 0] and a stored vector [s, sqrt(1 - s*s)] scores s.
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
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: vi.fn(async () => new Float32Array([1, 0])),
  isEmbeddingBackendUnavailable: () => false,
  warnEmbeddingBackendAbsentOnce: () => undefined,
  queueEmbedding: vi.fn(),
}));

import { runMigrations } from '../../db/migrations.js';
import { findNearDuplicateEntry } from '../store.js';
import { embeddingModelKey } from '../../memory/embedding-model.js';

const AGENT = 'agent-squad';
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-squad-near-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Squad', 'idle')").run(AGENT);
  mockDb.current.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'squad-embedder' }));
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function seedEntry(id: string, similarity: number, namespace: string | null): void {
  const vec = Buffer.from(new Float32Array([similarity, Math.sqrt(1 - similarity * similarity)]).buffer);
  mockDb.current!.prepare(`INSERT INTO vault_entries (id, agent_id, type, content, embedding, embedding_model, namespace, created_at, updated_at)
                VALUES (?, ?, 'fact', ?, ?, ?, ?, datetime('now'), datetime('now'))`)
    .run(id, AGENT, `entry ${id}`, vec, embeddingModelKey(), namespace);
}

describe('a squad note is not a near-duplicate of a personal save', () => {
  it('a squad entry inside the band gives no near-duplicate', async () => {
    seedEntry('squad-note', 0.85, 'squad:alpha');
    expect(await findNearDuplicateEntry('a personal save', AGENT)).toBeNull();
  });

  it('a personal entry at the same similarity still does', async () => {
    seedEntry('personal-note', 0.85, null);
    expect((await findNearDuplicateEntry('a personal save', AGENT))?.id).toBe('personal-note');
  });
});
