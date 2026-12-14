// Bringing back a memory's earlier words undoes the correction: the words swap places, so only one is ever live.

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
import { createEntry, getEntry } from '../store.js';

const OLD_WORDS = 'the blue binder holds the spare key';
const NEW_WORDS = 'the green shelf holds the spare key';

const db = (): Database.Database => mockDb.current!;

function call(method: string, path: string, body?: unknown): Promise<Response> {
  return vaultRouter.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Promise<Response>;
}
/** A memory seeded from the dashboard, then corrected by the owner's PUT; answers its id and its hidden copy's id. */
async function corrected(isPinned = false): Promise<{ id: string; copyId: string }> {
  const e = await createEntry({ agentId: 'manual', agentName: 'Dashboard', type: 'fact', content: OLD_WORDS, tags: [], isPinned, isPermanent: false, source: 'manual' });
  expect((await call('PUT', `/entries/${e.id}`, { content: NEW_WORDS })).status).toBe(200);
  const copy = db().prepare('SELECT id FROM vault_entries WHERE is_obsolete = 1').get() as { id: string };
  return { id: e.id, copyId: copy.id };
}
const rowsWith = (live: number, content: string): Array<{ id: string; superseded_by: string | null }> =>
  db().prepare('SELECT id, superseded_by FROM vault_entries WHERE is_obsolete = ? AND content = ?').all(live ? 0 : 1, content) as Array<{ id: string; superseded_by: string | null }>;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('bringing back earlier words', () => {
  it('puts them back in the memory, and the newer words become its one hidden copy', async () => {
    const { id, copyId } = await corrected();
    const res = await call('POST', `/entries/${copyId}/restore`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { id: string } }).data.id).toBe(id);
    expect(getEntry(id)).toMatchObject({ content: OLD_WORDS, isObsolete: false, retrievalCount: 1 });
    expect(db().prepare('SELECT COUNT(*) AS n FROM vault_entries WHERE is_obsolete = 0').get()).toEqual({ n: 1 });
    const copies = rowsWith(0, NEW_WORDS);
    expect(copies.length).toBe(1);
    expect(copies[0].id).not.toBe(copyId);
    expect(copies[0].superseded_by).toBe(id);
    expect(getEntry(copyId)).toBeNull();
    expect(rowsWith(0, OLD_WORDS)).toEqual([]);
  });

  it('the memory says the earlier words came from where they came from', async () => {
    const { id, copyId } = await corrected();
    expect(getEntry(id)!.source).toBe('owner');
    await call('POST', `/entries/${copyId}/restore`);
    expect(getEntry(id)!.source).toBe('manual');
  });

  it('a pinned memory stays pinned', async () => {
    const { id, copyId } = await corrected(true);
    await call('POST', `/entries/${copyId}/restore`);
    expect(getEntry(id)!.isPinned).toBe(true);
  });

  it('a hidden row whose replacement is gone comes back as before', async () => {
    db().prepare(`INSERT INTO vault_entries (id, agent_id, type, content, is_obsolete, superseded_by) VALUES ('orphan', 'manual', 'fact', ?, 1, 'no-such-row')`).run(OLD_WORDS);
    expect((await call('POST', '/entries/orphan/restore')).status).toBe(200);
    expect(getEntry('orphan')).toMatchObject({ isObsolete: false, supersededBy: null });
  });
});
