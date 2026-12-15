// A memory an agent noted on its own shows among those not yet kept by you; keeping it makes it the owner's.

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

import { runMigrations } from '../../db/migrations.js';
import { vaultRouter } from '../../gateway/routes/vault.js';
import { getEntry, listEntries } from '../store.js';

const db = (): Database.Database => mockDb.current!;
const SENSEI = 'sensei-one';

function call(method: string, path: string, body?: unknown): Promise<Response> {
  const init = body === undefined
    ? { method }
    : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  return vaultRouter.request(path, init) as Promise<Response>;
}

interface Row { id: string; source: string; confidence: number; isPinned: boolean; isPermanent: boolean }

async function listing(path = '/entries'): Promise<Row[]> {
  const res = await call('GET', path);
  expect(res.status).toBe(200);
  const body = await res.json() as { ok: boolean; data: Row[] };
  expect(body.ok).toBe(true);
  return body.data;
}

/** A vault row seeded directly, as the agent or the nightly review left it. */
function seed(id: string, over: { source?: string; agentId?: string; confidence?: number; pinned?: boolean } = {}): string {
  db().prepare(
    `INSERT INTO vault_entries (id, agent_id, type, content, confidence, is_permanent, is_pinned, tags, source, created_at, updated_at)
     VALUES (?, ?, 'fact', ?, ?, 0, ?, '[]', ?, datetime('now'), datetime('now'))`,
  ).run(id, over.agentId ?? SENSEI, `the fact of ${id}`, over.confidence ?? 0.4, over.pinned ? 1 : 0, over.source ?? 'agent');
  return id;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a memory the owner has not kept', () => {
  it('an agent-noted memory is listed among those not yet kept by you', async () => {
    const id = seed('agent-noted');
    expect((await listing('/entries?notFromOwner=1')).map((e) => e.id)).toEqual([id]);
  });

  it('keeping a memory makes it the owner\'s, at full confidence, without touching its pin', async () => {
    const id = seed('to-keep', { pinned: true });
    const res = await call('PUT', `/entries/${id}`, { keep: true });
    expect(res.status).toBe(200);
    const row = getEntry(id)!;
    expect(row.source).toBe('owner');
    expect(row.confidence).toBe(1);
    expect(row.isPinned).toBe(true);
    expect(row.isPermanent).toBe(false);
    expect((await listing('/entries?notFromOwner=1')).map((e) => e.id)).not.toContain(id);
  });

  it('the nightly review\'s and the old extracted memories are there too, the owner\'s own are not', async () => {
    seed('dreamer-noted', { source: 'dreamer' });
    seed('extracted', { source: 'extraction' });
    const ownWords = seed('owner-words', { source: 'owner' });
    const own = seed('owner-authored', { source: 'owner', agentId: 'manual' });
    const ids = (await listing('/entries?notFromOwner=1')).map((e) => e.id);
    expect(ids).toHaveLength(2);
    expect(ids).not.toContain(ownWords);
    expect(ids).not.toContain(own);
  });

  it('an agent\'s rewrite of one of his memories is listed; his hand-written dashboard memory is not', async () => {
    const rewritten = seed('owner-rewritten', { source: 'agent', agentId: 'manual' });
    seed('owner-hand-written', { source: 'manual', agentId: 'manual' });
    const ids = (await listing('/entries?notFromOwner=1')).map((e) => e.id);
    expect(ids).toEqual([rewritten]);
  });

  it('an agent still finds a memory that was never kept', () => {
    seed('never-kept');
    const found = listEntries({ search: 'the fact of never-kept', agentId: SENSEI, includeOwnerScope: true });
    expect(found.map((e) => e.id)).toEqual(['never-kept']);
  });
});
