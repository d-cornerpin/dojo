// A memory whose words change drops the vector of its old words, so a failed re-embed leaves it for the refresh.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }), setLogLevel: noop, setLogBroadcast: noop, readLogEntries: () => [] };
});
const embed = vi.hoisted(() => ({ fail: false }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async () => {
    if (embed.fail) throw new Error('embedding model unavailable');
    const v = new Float32Array(8); v[0] = 1; return v;
  },
  queueEmbedding: () => undefined,
  storeEmbedding: async () => undefined,
  refreshEmbedding: () => undefined,
  getEmbeddingStatus: () => ({}),
}));

import { runMigrations } from '../../db/migrations.js';
import { createEntry, updateEntry } from '../store.js';

const vectorOf = (id: string): { embedding: Buffer | null; embedding_model: string | null } =>
  mockDb.current!.prepare('SELECT embedding, embedding_model FROM vault_entries WHERE id = ?').get(id) as { embedding: Buffer | null; embedding_model: string | null };

async function seed(): Promise<string> {
  embed.fail = false;
  const e = await createEntry({ agentId: 'manual', agentName: 'Dashboard', type: 'fact', content: 'the blue binder holds the spare key', tags: [], isPinned: false, isPermanent: false, source: 'manual' });
  expect(vectorOf(e.id).embedding).not.toBeNull();
  embed.fail = true;
  return e.id;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a changed memory drops its old vector', () => {
  it('new words whose embed fails leave the row with no vector', async () => {
    const id = await seed();
    updateEntry(id, { content: 'the green shelf holds the spare key' });
    await new Promise((r) => setTimeout(r, 10));
    const row = vectorOf(id);
    expect(row.embedding).toBeNull();
    expect(row.embedding_model).toBeNull();
  });

  it('a change of tags only keeps the vector', async () => {
    const id = await seed();
    updateEntry(id, { tags: ['shelf'] });
    await new Promise((r) => setTimeout(r, 10));
    expect(vectorOf(id).embedding).not.toBeNull();
  });
});
