// restore-db.sh killed outright (SIGKILL, a power cut) while it copies the backup in leaves the old database whole:
// the copy goes beside it and is renamed over it only when complete. Needs macOS (`stat -f`).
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
const live = (): string => path.join(home, '.dojo', 'data', 'dojo.db');
const backup = (): string => path.join(home, '.dojo', 'data', 'backups', 'dojo-pre-a.db');

function makeDb(file: string, marker: string): void {
  const db = new Database(file);
  db.exec("create table _migrations(name text); insert into _migrations values ('001_x');");
  db.exec(`create table which(v text); insert into which values ('${marker}');`);
  db.close();
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'rd-kill-'));
  fs.mkdirSync(path.join(home, '.dojo', 'data', 'backups'), { recursive: true });
  binDir = path.join(home, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'launchctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // Copying the backup in writes half a file, then the script is killed with no chance to clean up.
  fs.writeFileSync(path.join(binDir, 'cp'),
    '#!/bin/sh\nfor last; do :; done\nsrc="$1"; case "$src" in -*) src="$2";; esac\n' +
    'case "$(basename "$src")" in dojo-pre-*) printf partial > "$last"; kill -9 "$PPID"; exit 1;; esac\n' +
    'exec /bin/cp "$@"\n', { mode: 0o755 });
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('a restore killed mid-copy', () => {
  it('leaves the old database whole and in place', () => {
    makeDb(backup(), 'backup');
    makeDb(live(), 'current');
    const r = spawnSync('/bin/bash', [SCRIPT, '--from', backup(), '--yes'], {
      env: { PATH: `${binDir}:${process.env.PATH}`, HOME: home, DOJO_PORT: '1' }, encoding: 'utf-8', timeout: 30_000,
    });
    expect(r.signal).toBe('SIGKILL');
    const db = new Database(live(), { readonly: true });
    try {
      expect(db.prepare('PRAGMA quick_check').pluck().get()).toBe('ok');
      expect(db.prepare('select v from which').pluck().get()).toBe('current');
    } finally { db.close(); }
  });
});
