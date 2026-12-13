// A memory corrected in place keeps its earlier words: the old words stay as a hidden row pointing at the live one.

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
import { createEntry, getEntry, listEntries } from '../store.js';
import { executeVaultUpdate } from '../tools.js';

const OLD_WORDS = 'the blue binder holds the spare key';
const NEW_WORDS = 'the green shelf holds the spare key';

const db = (): Database.Database => mockDb.current!;

function call(method: string, path: string, body?: unknown): Promise<Response> {
  return vaultRouter.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as Promise<Response>;
}
async function seed(content = OLD_WORDS): Promise<string> {
  const e = await createEntry({ agentId: 'manual', agentName: 'Dashboard', type: 'fact', content, tags: [], isPinned: false, isPermanent: false, source: 'manual' });
  return e.id;
}
/** The hidden rows of the vault: what Recently hidden lists. */
function hiddenRows(): Array<Record<string, unknown>> {
  return db().prepare('SELECT * FROM vault_entries WHERE is_obsolete = 1').all() as Array<Record<string, unknown>>;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a corrected memory keeps its earlier words', () => {
  it('vault_update with new words leaves the old words as one hidden copy pointing at the live memory', async () => {
    const id = await seed();
    await executeVaultUpdate('manual', { entry_id: id, new_content: NEW_WORDS, reason: 'corrected' });
    const live = getEntry(id)!;
    expect(live.content).toBe(NEW_WORDS);
    const copies = hiddenRows();
    expect(copies).toHaveLength(1);
    expect(copies[0].content).toBe(OLD_WORDS);
    expect(copies[0].source).toBe('manual');
    expect(copies[0].agent_id).toBe('manual');
    expect(copies[0].superseded_by).toBe(id);
    expect(copies[0].embedding).toBeNull();
    expect(copies[0].embedding_model).toBeNull();
  });

  it('the dashboard PUT with new content leaves the same hidden copy', async () => {
    const id = await seed();
    const res = await call('PUT', `/entries/${id}`, { content: NEW_WORDS });
    expect(res.status).toBe(200);
    expect(getEntry(id)!.content).toBe(NEW_WORDS);
    const copies = hiddenRows();
    expect(copies).toHaveLength(1);
    expect(copies[0].content).toBe(OLD_WORDS);
    expect(copies[0].superseded_by).toBe(id);
    expect(copies[0].embedding).toBeNull();
  });

  it('the hidden copy stays out of search and shows under Recently hidden', async () => {
    const id = await seed();
    await executeVaultUpdate('manual', { entry_id: id, new_content: NEW_WORDS, reason: 'corrected' });
    expect(listEntries({ search: OLD_WORDS })).toHaveLength(0);
    const res = await call('GET', '/entries?hidden=1');
    const body = await res.json() as { ok: boolean; data: Array<{ id: string; content: string; supersededBy: string | null }> };
    expect(body.ok).toBe(true);
    const copy = body.data.find((e) => e.content === OLD_WORDS);
    expect(copy).toBeDefined();
    expect(copy!.supersededBy).toBe(id);
  });

  it('a pin or tag change, or the same words, makes no copy', async () => {
    const id = await seed();
    await call('PUT', `/entries/${id}`, { pin: true });
    await call('PUT', `/entries/${id}`, { tags: ['shelf'] });
    await call('PUT', `/entries/${id}`, { content: OLD_WORDS });
    expect(hiddenRows()).toHaveLength(0);
    expect(getEntry(id)!.content).toBe(OLD_WORDS);
  });

  it('a credential refusal makes no copy', async () => {
    const id = await seed();
    const out = await executeVaultUpdate('manual', { entry_id: id, new_content: 'api_key: abcdefgh12345678', reason: 'oops' });
    expect(out).toMatch(/credential/i);
    expect(getEntry(id)!.content).toBe(OLD_WORDS);
    expect(hiddenRows()).toHaveLength(0);
  });

  it('deleting the memory also deletes its earlier words, and only those', async () => {
    const id = await seed();
    const other = await seed('the red box holds the old letters');
    await call('PUT', `/entries/${id}`, { content: NEW_WORDS });
    const res = await call('DELETE', `/entries/${id}`);
    expect(res.status).toBe(200);
    const left = db().prepare('SELECT COUNT(*) AS n FROM vault_entries WHERE content IN (?, ?)').get(OLD_WORDS, NEW_WORDS) as { n: number };
    expect(left.n).toBe(0);
    expect(getEntry(other)?.content).toBe('the red box holds the old letters');
  });

  it('earlier words brought back from Recently hidden get a vector in the background', async () => {
    const id = await seed();
    await executeVaultUpdate('manual', { entry_id: id, new_content: NEW_WORDS, reason: 'corrected' });
    const copyId = hiddenRows()[0].id as string;
    const res = await call('POST', `/entries/${copyId}/restore`);
    expect(res.status).toBe(200);
    await vi.waitFor(() => {
      const row = db().prepare('SELECT embedding, embedding_model FROM vault_entries WHERE id = ?').get(copyId) as { embedding: Buffer | null; embedding_model: string | null };
      expect(row.embedding).not.toBeNull();
      expect(row.embedding_model).not.toBeNull();
    });
  });
});