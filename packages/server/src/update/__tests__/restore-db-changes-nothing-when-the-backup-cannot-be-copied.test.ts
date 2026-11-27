// restore-db.sh changes nothing when the backup cannot be copied in beside the database: the live database and
// its tail stay, and nothing is put back. The real script runs against a scratch HOME with stub `launchctl` and
// `cp`. Needs macOS (`stat -f`).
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

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'rd-cpfail-'));
  fs.mkdirSync(path.join(home, '.dojo', 'data', 'backups'), { recursive: true });
  binDir = path.join(home, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'launchctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

/** A database with a migration row and a marker row, the way the platform's snapshots look. */
function makeDb(file: string, marker: string): void {
  const db = new Database(file);
  db.exec('create table _migrations(name text)');
  db.exec("insert into _migrations values ('001_x')");
  db.exec('create table which(v text)');
  db.exec(`insert into which values ('${marker}')`);
  db.close();
}

/** cp that writes a cut-off file and fails when a dojo-pre-* backup is copied in beside .../data/dojo.db; otherwise the real cp. */
function installFailingCp(): void {
  fs.writeFileSync(path.join(binDir, 'cp'),
    '#!/bin/sh\n' +
    'for last; do :; done\n' +
    'src="$1"; case "$src" in -*) src="$2";; esac\n' +
    'case "$(basename "$src")" in dojo-pre-*) case "$last" in */data/dojo.db.placing) printf partial > "$last"; exit 1;; esac;; esac\n' +
    'exec /bin/cp "$@"\n', { mode: 0o755 });
}

function runRestore(from: string): { status: number | null; out: string } {
  const r = spawnSync('/bin/bash', [SCRIPT, '--from', from, '--yes'], {
    env: { PATH: `${binDir}:${process.env.PATH}`, HOME: home, DOJO_PORT: '1' },
    encoding: 'utf-8',
    timeout: 30_000,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function liveMarker(): string {
  const db = new Database(path.join(home, '.dojo', 'data', 'dojo.db'), { readonly: true });
  try {
    return (db.prepare('select v from which').get() as { v: string }).v;
  } finally {
    db.close();
  }
}

const BACKUP = (): string => path.join(home, '.dojo', 'data', 'backups', 'dojo-pre-a.db');

describe('restore-db.sh when the backup cannot be copied in', () => {
  it('leaves the database and its tail as they were, says nothing was changed, and puts nothing back', () => {
    makeDb(BACKUP(), 'backup');
    makeDb(path.join(home, '.dojo', 'data', 'dojo.db'), 'current');
    const wal = path.join(home, '.dojo', 'data', 'dojo.db-wal');
    fs.writeFileSync(wal, '');
    installFailingCp();
    const { status, out } = runRestore(BACKUP());
    expect(status).toBe(1);
    expect(out).toContain('Nothing has been changed');
    expect(out).not.toContain('put back');
    expect(out).not.toContain('COULD NOT PUT IT BACK');
    expect(fs.existsSync(wal), 'the database\'s own tail is left beside it').toBe(true);
    expect(fs.existsSync(path.join(home, '.dojo', 'data', 'dojo.db.placing'))).toBe(false);
    expect(fs.readdirSync(path.join(home, '.dojo', 'data', 'backups')), 'no copy of an untouched database is left').toEqual(['dojo-pre-a.db']);
    expect(liveMarker()).toBe('current');
  });

  it('control: a working cp puts the backup in place and exits 0', () => {
    makeDb(BACKUP(), 'backup');
    makeDb(path.join(home, '.dojo', 'data', 'dojo.db'), 'current');
    const { status } = runRestore(BACKUP());
    expect(status).toBe(0);
    expect(liveMarker()).toBe('backup');
  });
});
