// A hidden memory can be brought back: the Vault's recently-hidden listing shows what was hidden in the
// last 14 days, newest hidden first, and bringing one back makes it live again, counted as used once.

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
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogLevel: noop, setLogBroadcast: noop, setLogScrub: noop,
    readLogEntries: () => [], readLogFiles: () => [],
  };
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
import { getEntry } from '../store.js';
import { executeVaultForget } from '../tools.js';
import { runEngineMaintenance } from '../maintenance.js';

const db = (): Database.Database => mockDb.current!;
const SENSEI = 'sensei-one';

function call(method: string, path: string, body?: unknown): Promise<Response> {
  const init = body === undefined
    ? { method }
    : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  return vaultRouter.request(path, init) as Promise<Response>;
}

async function listing(path = '/entries'): Promise<Array<{ id: string; supersededBy: string | null }>> {
  const res = await call('GET', path);
  expect(res.status).toBe(200);
  const body = await res.json() as { ok: boolean; data: Array<{ id: string; supersededBy: string | null }> };
  expect(body.ok).toBe(true);
  return body.data;
}

/** SQLite's own clock reads `now` the same way, so the seeded dates are the real ones, in its format. */
const ago = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);

/** A vault row seeded directly, dated `daysAgo` back from the real clock. */
function seedEntry(id: string, daysAgo = 0, over: { obsolete?: boolean; supersededBy?: string | null; confidence?: number } = {}): string {
  const at = ago(daysAgo);
  db().prepare(
    `INSERT INTO vault_entries (id, agent_id, type, content, confidence, is_obsolete, superseded_by, retrieval_count, created_at, updated_at)
     VALUES (?, ?, 'fact', ?, ?, ?, ?, 0, ?, ?)`,
  ).run(id, SENSEI, `the fact of ${id}`, over.confidence ?? 0.8, over.obsolete ? 1 : 0, over.supersededBy ?? null, at, at);
  return id;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare(`INSERT INTO agents (id, name, classification) VALUES (?, 'Sensei One', 'sensei')`).run(SENSEI);
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('recently hidden', () => {
  it('a memory forgotten through the agent tool shows in the hidden listing only', async () => {
    const id = seedEntry('forgotten-one');
    expect(executeVaultForget(SENSEI, { entry_id: id, reason: 'no longer true' })).toMatch(/marked as obsolete/i);
    expect(getEntry(id)!.isObsolete).toBe(true);
    expect((await listing('/entries?hidden=1')).map((e) => e.id)).toEqual([id]);
    expect((await listing('/entries')).map((e) => e.id)).not.toContain(id);
  });

  it('bringing a hidden memory back makes it live, counted as used once', async () => {
    const id = seedEntry('hidden-one', 0, { obsolete: true, confidence: 0.2 });
    const res = await call('POST', `/entries/${id}/restore`);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data: { id: string } };
    expect(body.ok).toBe(true);
    expect(body.data.id).toBe(id);
    const row = getEntry(id)!;
    expect(row.isObsolete).toBe(false);
    expect(row.retrievalCount).toBe(1);
    expect(row.confidence).toBeGreaterThanOrEqual(0.5);
    expect((await listing('/entries')).map((e) => e.id)).toContain(id);
  });

  it('a brought-back memory survives the nightly maintenance', async () => {
    const id = seedEntry('old-one', 200);
    executeVaultForget(SENSEI, { entry_id: id, reason: 'stale' });
    expect((await call('POST', `/entries/${id}/restore`)).status).toBe(200);
    runEngineMaintenance();
    expect(getEntry(id)!.isObsolete).toBe(false);
  });

  it('the hidden listing covers the last 14 days, newest hidden first', async () => {
    seedEntry('hidden-old', 20, { obsolete: true });
    const weekAgo = seedEntry('hidden-week', 5, { obsolete: true });
    const yesterday = seedEntry('hidden-yesterday', 1, { obsolete: true });
    expect((await listing('/entries?hidden=1')).map((e) => e.id)).toEqual([yesterday, weekAgo]);
  });

  it('a replaced memory is listed with its replacement, and bringing it back swaps their words', async () => {
    const old = seedEntry('hidden-old-one', 0, { obsolete: true, supersededBy: 'hidden-new-one' });
    seedEntry('hidden-new-one');
    const rows = await listing('/entries?hidden=1');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old, supersededBy: 'hidden-new-one' });
    expect((await call('POST', `/entries/${old}/restore`)).status).toBe(200);
    expect(getEntry(old)).toBeNull();
    const copies = await listing('/entries?hidden=1');
    expect(copies).toHaveLength(1);
    expect(copies[0].supersededBy).toBe('hidden-new-one');
    expect(getEntry(copies[0].id)!.content).toBe('the fact of hidden-new-one');
    expect(getEntry('hidden-new-one')).toMatchObject({ isObsolete: false, content: 'the fact of hidden-old-one' });
  });

  it('bringing back a memory that is not hidden is refused', async () => {
    const id = seedEntry('live-one');
    const res = await call('POST', `/entries/${id}/restore`);
    expect(res.status).toBe(404);
    const body = await res.json() as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe('That memory is not hidden.');
  });
});