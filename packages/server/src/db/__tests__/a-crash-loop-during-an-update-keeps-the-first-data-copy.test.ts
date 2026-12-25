// An update records, on its episode, the data copy taken before its first migration, and records it before that
// migration runs. Later starts take newer copies of the half-changed data; they never replace the record and never
// delete the copy it names, also when the same update was tried and rolled back before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { runMigrations, migrationFileNames } from '../migrations.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { markPendingUpdate, markBootingNew, recordBootAttempt, synthesizeMigrationBootEpisode, updateMarker, readMarker, UPDATE_STATE_PATH } from '../../update-state.js';
import { boxBefore901, FILE } from './helpers/a-box-before-901.js';

/** A step after 901 that can run again: the one the crash loop leaves owed. */
const LAST = migrationFileNames().find((f) => f.includes('owner_pause_author'))!;
const appliedIn = (file: string): string[] => {
  const db = new Database(file, { readonly: true });
  try { return (db.prepare('SELECT name FROM _migrations').all() as { name: string }[]).map((r) => r.name); } finally { db.close(); }
};

const backupsDir = (): string => path.join(path.dirname(doneDb().name), 'backups');
const DAY_S = 86_400;

/** One start of the platform, launchd's ten seconds after the last. */
function start(n: number): void {
  vi.setSystemTime(new Date(Date.parse('2026-11-16T10:00:00.000Z') + n * 10_000));
  recordBootAttempt();
  runMigrations();
}

/** The owner presses Update: a new episode, up to the restart. */
function update(): void {
  markPendingUpdate({ targetVersion: '3.5.0', previousVersion: '3.4.1', backupDir: '/b', stagingDir: '/s' });
  markBootingNew();
}

/** The last step is owed again, as after a start that died before it. */
const oweLast = (): void => { doneDb().prepare('DELETE FROM _migrations WHERE name = ?').run(LAST); };

/** The update's first step fails: a table it makes is there already. */
const breakFirstStep = (): void => { doneDb().exec('CREATE TEMP TABLE _td_ev (x)'); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  boxBefore901();
  fs.rmSync(backupsDir(), { recursive: true, force: true });
  fs.rmSync(UPDATE_STATE_PATH, { force: true });
  update();
});

afterEach(() => { vi.useRealTimers(); });

describe('a crash loop during an update keeps the first data copy', () => {
  it('the copy on the episode is the one from before the first migration', () => {
    // Start 1: 901 commits, then the process dies before the last step runs.
    doneDb().prepare('INSERT OR IGNORE INTO _migrations (name) VALUES (?)').run(LAST);
    start(0);
    const first = readMarker()?.dataBackup;
    expect(first).toBeTruthy();
    // Starts 2 and 3: the last step is still owed; each start snapshots the half-changed data first.
    for (const n of [1, 2]) {
      oweLast();
      start(n);
    }
    expect(readMarker()?.dataBackup).toBe(first);
    expect(readMarker()?.migrationsRanDuringEpisode).toBe(true);
    expect(fs.existsSync(first!)).toBe(true);
    expect(appliedIn(first!)).not.toContain(FILE);
  });

  it('the copy is on the episode before the first migration runs', () => {
    breakFirstStep();
    expect(() => start(0)).toThrow();
    expect(appliedIn(doneDb().name)).not.toContain(FILE);
    expect(appliedIn(readMarker()!.dataBackup!)).not.toContain(FILE);
  });

  it('no migration runs when the copy cannot be recorded', () => {
    fs.chmodSync(path.dirname(UPDATE_STATE_PATH), 0o500);
    try { expect(() => start(0)).toThrow(/could not be recorded/); } finally { fs.chmodSync(path.dirname(UPDATE_STATE_PATH), 0o700); }
    expect(doneDb().prepare('SELECT 1 FROM _migrations WHERE name = ?').get(FILE)).toBeUndefined();
  });

  it('after a refused rollback the next start goes on with the record, its copy and its spent rollback', () => {
    start(0);
    const first = readMarker()!.dataBackup!;
    for (const n of [1, 2]) { oweLast(); start(n); }
    // As the watchdog leaves it (auto-rollback.ts): the one rollback was spent and rollback.sh refused.
    updateMarker((m) => ({ ...m!, phase: 'failed-permanently', rollbackCount: 1 }));
    oweLast();
    vi.setSystemTime(new Date('2026-11-16T10:01:00.000Z'));
    expect(recordBootAttempt()).toBeNull();
    synthesizeMigrationBootEpisode('3.5.0');
    runMigrations();
    expect(readMarker()).toMatchObject({ phase: 'booting-new', bootAttempts: 1, dataBackup: first, rollbackCount: 1 });
    expect(fs.existsSync(first)).toBe(true);
  });

  it('a second try of the same update keeps its own copy, not the one of the first try, and at most three stay', () => {
    // The first try left a copy from the same step, a day older.
    start(0);
    const yesterday = readMarker()!.dataBackup!;
    const old = new Date('2026-11-15T10:00:00.000Z').getTime() / 1000 - DAY_S;
    fs.utimesSync(yesterday, old, old);
    for (const f of migrationFileNames().filter((n) => n >= FILE)) doneDb().prepare('DELETE FROM _migrations WHERE name = ?').run(f);
    update();
    breakFirstStep();
    expect(() => start(1)).toThrow();
    const today = readMarker()!.dataBackup!;
    expect(today).not.toBe(yesterday);
    fs.utimesSync(today, old + 3600, old + 3600);   // copies take their file time from the real clock
    for (const n of [2, 3, 4]) expect(() => start(n)).toThrow();
    expect(readMarker()?.dataBackup).toBe(today);
    expect(fs.existsSync(today)).toBe(true);
    expect(fs.existsSync(yesterday)).toBe(false);
    expect(fs.readdirSync(backupsDir())).toHaveLength(3);
  });
});
