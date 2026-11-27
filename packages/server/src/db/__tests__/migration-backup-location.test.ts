// These tests pin where pre-migration backups are written: a backup goes beside
// the database file it copies, and a database with no file on disk is not copied.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { mockDb } = vi.hoisted(() => ({
  mockDb: { current: null as Database.Database | null },
}));

// getDb is mocked but getDbPath stays real: a destination derived from it would fail these tests.
vi.mock('../connection.js', async () => {
  const actual = await vi.importActual<typeof import('../connection.js')>('../connection.js');
  return {
    ...actual,
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
  };
});

import { runMigrations } from '../migrations.js';
import { ensurePreChainBackup } from '../migration-backup.js';
import { getDbPath } from '../connection.js';

// One file already applied, so the "nothing applied yet" carve-out does not fire.
const FILES = ['001_first.sql', '002_second.sql'];
const PENDING = ['002_second.sql'];

/** A database whose `config` table exists, as runMigrations guarantees before the chain. */
function withConfigTable(db: Database.Database): Database.Database {
  db.exec(`CREATE TABLE IF NOT EXISTS config (
    key TEXT PRIMARY KEY, value TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  return db;
}

/** Every `dojo-pre-*.db` under a directory, or [] when the directory does not exist. */
function restorePoints(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter(f => f.startsWith('dojo-pre-') && f.endsWith('.db')).sort();
  } catch {
    return [];
  }
}

describe('pre-migration backup: destination', () => {
  const realBackupsDir = path.join(path.dirname(getDbPath()), 'backups');
  const cwdBackupsDir = path.join(process.cwd(), 'backups');
  let scratch: string;
  let before: { real: string[]; cwd: string[] };

  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-backup-loc-'));
    before = { real: restorePoints(realBackupsDir), cwd: restorePoints(cwdBackupsDir) };
  });

  afterEach(() => {
    mockDb.current?.close();
    mockDb.current = null;
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('writes NOTHING when the connection has no file on disk (:memory:)', () => {
    mockDb.current = withConfigTable(new Database(':memory:'));

    // The full chain runs first, as on a real boot, before the backup is asked for.
    runMigrations();
    const applied = mockDb.current.prepare('SELECT COUNT(*) AS c FROM _migrations').get() as { c: number };
    expect(applied.c).toBeGreaterThan(100);

    // Called again with applied history: an empty chain alone would not be what stops it.
    ensurePreChainBackup(mockDb.current, FILES, PENDING);

    expect(restorePoints(realBackupsDir)).toEqual(before.real);
    expect(restorePoints(cwdBackupsDir)).toEqual(before.cwd);
  });

  it('writes beside the database it snapshots, not beside getDbPath()', () => {
    const dbFile = path.join(scratch, 'dojo.db');
    mockDb.current = withConfigTable(new Database(dbFile));

    ensurePreChainBackup(mockDb.current, FILES, PENDING);

    const mine = restorePoints(path.join(scratch, 'backups'));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatch(/^dojo-pre-\d+-of-\d+-.*\.db$/);

    // A real snapshot, openable and consistent.
    const snap = new Database(path.join(scratch, 'backups', mine[0]!), { readonly: true });
    try {
      expect(snap.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      snap.close();
    }

    expect(restorePoints(realBackupsDir)).toEqual(before.real);
    expect(restorePoints(cwdBackupsDir)).toEqual(before.cwd);
  });

  it('in production the connection and getDbPath() name the same file', async () => {
    // Uses the real (unmocked) connection module under a scratch DOJO_HOME, as a real boot does.
    const scratchHome = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-backup-home-'));
    try {
      vi.stubEnv('DOJO_HOME', scratchHome);
      vi.resetModules();
      const connection = await vi.importActual<typeof import('../connection.js')>('../connection.js');
      const db = connection.getDb();
      try {
        expect(db.name).toBe(connection.getDbPath());
        expect(path.dirname(db.name)).toBe(path.join(scratchHome, '.dojo', 'data'));
      } finally {
        connection.closeDb();
      }
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(scratchHome, { recursive: true, force: true });
    }
  });
});
