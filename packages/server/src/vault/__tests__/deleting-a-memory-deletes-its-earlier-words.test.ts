// Deleting a memory deletes its earlier words at any depth, and never a row that leads to another memory.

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
// A different vector per call, so the duplicate check never merges two test facts.
vi.mock('../../memory/embeddings.js', () => {
  let n = 0;
  return {
    generateEmbedding: async () => { const v = new Float32Array(8); v[n++ % 8] = 1; return v; },
    queueEmbedding: () => undefined,
    storeEmbedding: async () => undefined,
    refreshEmbedding: () => undefined,
    getEmbeddingStatus: () => ({}),
  };
});

import { runMigrations } from '../../db/migrations.js';
import { vaultRouter } from '../../gateway/routes/vault.js';
import { createEntry } from '../store.js';

const db = (): Database.Database => mockDb.current!;

function call(method: string, path: string, body?: unknown): Promise<Response> {
  return vaultRouter.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Promise<Response>;
}
async function seed(content: string): Promise<string> {
  const e = await createEntry({ agentId: 'manual', agentName: 'Dashboard', type: 'fact', content, tags: [], isPinned: false, isPermanent: false, source: 'manual' });
  return e.id;
}
/** A hidden row seeded directly, pointing at `supersededBy`. */
function seedHidden(id: string, supersededBy: string): string {
  db().prepare(
    `INSERT INTO vault_entries (id, agent_id, type, content, confidence, is_obsolete, superseded_by, created_at, updated_at)
     VALUES (?, 'manual', 'fact', ?, 0.8, 1, ?, datetime('now'), datetime('now'))`,
  ).run(id, `the words of ${id}`, supersededBy);
  return id;
}
const exists = (id: string): boolean => !!db().prepare('SELECT 1 FROM vault_entries WHERE id = ?').get(id);
const copiesOf = (id: string): string[] =>
  (db().prepare('SELECT id FROM vault_entries WHERE superseded_by = ?').all(id) as Array<{ id: string }>).map((r) => r.id);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('deleting a memory deletes its earlier words', () => {
  it('a memory changed twice in place goes with both hidden copies, and Recently hidden lists none', async () => {
    const id = await seed('the blue binder holds the spare key');
    await call('PUT', `/entries/${id}`, { content: 'the green shelf holds the spare key' });
    await call('PUT', `/entries/${id}`, { content: 'the red drawer holds the spare key' });
    const copies = copiesOf(id);
    expect(copies).toHaveLength(2);
    expect((await call('DELETE', `/entries/${id}`)).status).toBe(200);
    for (const gone of [id, ...copies]) expect(exists(gone)).toBe(false);
    const body = await (await call('GET', '/entries?hidden=1')).json() as { data: Array<{ id: string }> };
    expect(body.data.filter((e) => [id, ...copies].includes(e.id))).toHaveLength(0);
  });

  it('a chain two deep is deleted whole', async () => {
    const id = await seed('the attic holds the winter coats');
    seedHidden('earlier', id);
    seedHidden('earliest', 'earlier');
    expect((await call('DELETE', `/entries/${id}`)).status).toBe(200);
    for (const gone of [id, 'earlier', 'earliest']) expect(exists(gone)).toBe(false);
  });

  it('another memory and its hidden copy are untouched', async () => {
    const id = await seed('the attic holds the winter coats');
    const other = await seed('the cellar holds the garden tools');
    seedHidden('earlier', id);
    seedHidden('other-copy', other);
    await call('DELETE', `/entries/${id}`);
    expect(exists(other)).toBe(true);
    expect(exists('other-copy')).toBe(true);
  });

  it('deleting a hidden copy removes only that copy', async () => {
    const id = await seed('the attic holds the winter coats');
    seedHidden('earlier', id);
    seedHidden('sibling', id);
    expect((await call('DELETE', '/entries/earlier')).status).toBe(200);
    expect(exists('earlier')).toBe(false);
    expect(exists(id)).toBe(true);
    expect(exists('sibling')).toBe(true);
  });
});
