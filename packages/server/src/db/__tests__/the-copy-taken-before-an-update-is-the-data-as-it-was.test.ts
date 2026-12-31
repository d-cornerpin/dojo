// The copy taken before an update holds nothing the new start wrote to the database first: the planner
// statistics come after it.
import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import BetterSqlite from 'better-sqlite3';

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-pre-update-copy-'));
vi.stubEnv('DOJO_HOME', home);

const { getDb, closeDb } = await import('../connection.js');
const { runMigrations, migrationFileNames } = await import('../migrations.js');

afterAll(() => {
  closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const statistics = "SELECT name FROM sqlite_master WHERE name = 'sqlite_stat1'";

describe('the copy taken before an update', () => {
  it('has no statistics the update had not yet made', () => {
    runMigrations();
    // The box as the version before left it: one change not yet applied, and no statistics.
    const pending = migrationFileNames().find((f) => f.startsWith('218_'))!;
    getDb().prepare('DELETE FROM _migrations WHERE name = ?').run(pending);
    getDb().exec('DROP TABLE IF EXISTS sqlite_stat1; DROP TABLE IF EXISTS sqlite_stat4');
    closeDb();
    const before = new BetterSqlite(path.join(home, '.dojo', 'data', 'dojo.db'));
    before.exec('DROP TABLE IF EXISTS sqlite_stat1; DROP TABLE IF EXISTS sqlite_stat4');   // closing refreshes them
    before.close();

    runMigrations();

    const backups = path.join(home, '.dojo', 'data', 'backups');
    const copies = fs.readdirSync(backups).filter((f) => f.endsWith('.db'));
    expect(copies).toHaveLength(1);
    const copy = new BetterSqlite(path.join(backups, copies[0]), { readonly: true });
    expect(copy.prepare(statistics).get()).toBeUndefined();
    copy.close();
    expect(getDb().prepare(statistics).get()).toBeDefined();
  });
});
