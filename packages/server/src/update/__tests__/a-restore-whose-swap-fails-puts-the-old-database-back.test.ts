// restore-db.sh whose swap fails after the old database's tail was removed puts the old database back, says so,
// and leaves no half-placed copy. The real script runs against a scratch HOME with stub `launchctl` and `mv`.
// Needs macOS (`stat -f`).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(path.resolve(HERE, '../../../../..'), 'deploy/scripts/restore-db.sh');

let home: string;
let binDir: string;
const dataDir = (): string => path.join(home, '.dojo', 'data');
const live = (): string => path.join(dataDir(), 'dojo.db');
const backup = (): string => path.join(dataDir(), 'backups', 'dojo-pre-a.db');

function makeDb(file: string, marker: string): void {
  const db = new Database(file);
  db.exec("create table _migrations(name text); insert into _migrations values ('001_x');");
  db.exec(`create table which(v text); insert into which values ('${marker}');`);
  db.close();
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'rd-swapfail-'));
  fs.mkdirSync(path.join(dataDir(), 'backups'), { recursive: true });
  binDir = path.join(home, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'launchctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // The first rename over the live database fails; every later one is the real mv.
  fs.writeFileSync(path.join(binDir, 'mv'),
    '#!/bin/sh\nfor last; do :; done\n' +
    `case "$last" in */data/dojo.db) [ -e "${binDir}/failed-once" ] || { : > "${binDir}/failed-once"; exit 1; };; esac\n` +
    'exec /bin/mv "$@"\n', { mode: 0o755 });
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('a restore whose swap fails', () => {
  it('puts the old database back byte for byte, says so, and leaves no stray copy', () => {
    makeDb(backup(), 'backup');
    makeDb(live(), 'current');
    fs.writeFileSync(`${live()}-wal`, '');
    const r = spawnSync('/bin/bash', [SCRIPT, '--from', backup(), '--yes'], {
      env: { PATH: `${binDir}:${process.env.PATH}`, HOME: home, DOJO_PORT: '1' }, encoding: 'utf-8', timeout: 30_000,
    });
    const out = `${r.stdout}${r.stderr}`;
    expect(r.status).toBe(1);
    const safety = fs.readdirSync(path.join(dataDir(), 'backups')).filter((f) => f.startsWith('dojo-replaced-'));
    expect(safety).toHaveLength(1);
    const safetyPath = path.join(dataDir(), 'backups', safety[0]);
    expect(out).toContain(`Your previous database has been put back from ${safetyPath}`);
    expect(out).not.toContain('COULD NOT PUT IT BACK');
    expect(out).not.toContain('DONE.');
    expect(fs.readFileSync(live()).equals(fs.readFileSync(safetyPath))).toBe(true);
    const db = new Database(live(), { readonly: true });
    try {
      expect(db.prepare('PRAGMA quick_check').pluck().get()).toBe('ok');
      expect(db.prepare('select v from which').pluck().get()).toBe('current');
    } finally { db.close(); }
    expect(fs.readdirSync(dataDir()).sort()).toEqual(['backups', 'dojo.db']);
    expect(fs.readdirSync(path.join(dataDir(), 'backups')).sort()).toEqual(['dojo-pre-a.db', safety[0]].sort());
  });
});
