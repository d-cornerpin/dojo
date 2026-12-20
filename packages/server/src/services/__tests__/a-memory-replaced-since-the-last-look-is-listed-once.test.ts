// A memory and its replacement both made since the last look are one change: the replacement, beside the words it replaced.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const live = vi.hoisted(() => ({ primary: 'primary', at: Date.parse('2026-11-01T09:00:00.000Z') }));

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-changes', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));

import { runMigrations } from '../../db/migrations.js';
import { createEntry } from '../../vault/store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { changesSince } from '../look/changes.js';
import type { Cursors } from '../look/state.js';

const FRESH: Cursors = {
  msgSeq: 0, vaultAt: '', vaultId: '', calendarKeys: null,
  workClosedAt: 0, workId: '', contactAt: '', contactId: '',
};
const db = (): Database.Database => mockDb.current!;
/** A time SQLite reports in its own text form: the faked JS clock does not reach SQLite's `now`. */
const sqlTime = (mods: string): string => (db().prepare(`SELECT datetime('now', ?) AS t`).get(mods) as { t: string }).t;
const fact = (content: string) => createEntry({ agentId: live.primary, type: 'fact', content });
const replace = (olderId: string, newerId: string): void => {
  db().prepare('UPDATE vault_entries SET is_obsolete = 1, superseded_by = ? WHERE id = ?').run(newerId, olderId);
};

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  d.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Agent', 'idle', '1970-01-01')`)
    .run(live.primary);
  d.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)`).run(live.primary);
  clearPlatformConfigCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(live.at);
});

afterEach(() => {
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
  clearPlatformConfigCache();
});

describe('a memory replaced inside one look window', () => {
  it('is listed once, as the replacement beside the words it replaced', async () => {
    const older = await fact('The shoot permit is for March 20.');
    db().prepare('UPDATE vault_entries SET created_at = ? WHERE id = ?').run(sqlTime('-2 hours'), older.id);
    const newer = await fact('The shoot permit is for March 12.');
    replace(older.id, newer.id);
    const r = await changesSince({ ...FRESH, vaultAt: sqlTime('-1 day') });
    expect(r.changes.map((c) => c.ref)).toEqual([`vault:${newer.id}`]);
    expect(r.changes[0].line).toContain('a memory was replaced: The shoot permit is for March 20.');
    expect(r.changes[0].line).not.toContain('new memory');
  });

  it('is still listed once when the old row came before the cursor', async () => {
    const older = await fact('The shoot permit is for March 20.');
    db().prepare('UPDATE vault_entries SET created_at = ? WHERE id = ?').run(sqlTime('-2 days'), older.id);
    const newer = await fact('The shoot permit is for March 12.');
    replace(older.id, newer.id);
    const r = await changesSince({ ...FRESH, vaultAt: sqlTime('-1 day') });
    expect(r.changes.map((c) => c.ref)).toEqual([`vault:${newer.id}`]);
  });

  it('moves the cursor past both rows', async () => {
    const older = await fact('The shoot permit is for March 20.');
    db().prepare('UPDATE vault_entries SET created_at = ? WHERE id = ?').run(sqlTime('-2 hours'), older.id);
    const newer = await fact('The shoot permit is for March 12.');
    replace(older.id, newer.id);
    const r = await changesSince({ ...FRESH, vaultAt: sqlTime('-1 day') });
    const row = db().prepare('SELECT created_at FROM vault_entries WHERE id = ?').get(newer.id) as { created_at: string };
    expect(r.cursors.vaultAt).toBe(row.created_at);
    expect(r.cursors.vaultId).toBe(newer.id);
    expect((await changesSince(r.cursors)).changes).toEqual([]);
  });
});
