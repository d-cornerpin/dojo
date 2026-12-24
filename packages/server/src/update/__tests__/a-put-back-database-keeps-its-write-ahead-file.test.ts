// A restore that does not verify puts the current database back with the write-ahead file that
// was kept beside its plain copy, so the latest writes are not lost. The REAL script runs against
// a scratch HOME with a stub `launchctl`; its `sqlite3` cannot snapshot, and finds the restored
// database damaged.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../deploy/scripts/restore-db.sh');
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'restore-wal-'));
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('restore-db.sh puts back a database that was kept as a plain copy', () => {
  it('brings its write-ahead file with it', () => {
    const realSqlite = spawnSync('/bin/sh', ['-c', 'command -v sqlite3'], { encoding: 'utf-8' }).stdout.trim();
    const bin = path.join(home, 'bin'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'launchctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sqlite3'), `#!/bin/sh
case "$*" in *"VACUUM INTO"*) exit 1;; *data/dojo.db*integrity_check*) echo damaged; exit 0;; esac
exec "${realSqlite}" "$@"\n`, { mode: 0o755 });
    const data = path.join(home, '.dojo', 'data');
    fs.mkdirSync(path.join(data, 'backups'), { recursive: true });
    const make = (file: string): InstanceType<typeof Database> => {
      const db = new Database(file);
      db.exec("create table _migrations(name text); insert into _migrations values ('001_x'); create table which(v text)");
      return db;
    };
    make(path.join(data, 'backups', 'dojo-pre-a.db')).close();
    // A current database whose newest row is only in its write-ahead file, as after a hard stop.
    const open = path.join(home, 'open.db');
    const db = make(open);
    db.pragma('journal_mode = WAL');
    db.pragma('wal_autocheckpoint = 0');
    db.exec("insert into which values ('latest')");
    fs.copyFileSync(open, path.join(data, 'dojo.db'));
    fs.copyFileSync(`${open}-wal`, path.join(data, 'dojo.db-wal'));
    db.close();

    const r = spawnSync('/bin/bash', [SCRIPT, '--latest', '--yes'], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, DOJO_PORT: '1' }, encoding: 'utf-8', timeout: 30_000,
    });
    expect(r.stdout).toContain('has been put back');
    const back = new Database(path.join(data, 'dojo.db'), { readonly: true });
    expect(back.prepare('select v from which').all()).toEqual([{ v: 'latest' }]);
    back.close();
  });
});
