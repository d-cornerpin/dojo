// The restore list names the last database step applied to each copy, whatever its number.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../deploy/scripts/restore-db.sh');
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'restore-list-'));
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('restore-db.sh --list', () => {
  it('says "up to" the step applied last, a 9xx one included', () => {
    const backups = path.join(home, '.dojo', 'data', 'backups');
    fs.mkdirSync(backups, { recursive: true });
    const db = new Database(path.join(backups, 'dojo-pre-a.db'));
    db.exec("create table _migrations(name text); insert into _migrations values ('218_x'), ('916_y')");
    db.close();
    const r = spawnSync('/bin/bash', [SCRIPT, '--list'], { env: { PATH: '/usr/bin:/bin', HOME: home }, encoding: 'utf-8', timeout: 30_000 });
    expect(r.stdout).toContain('up to 916_y');
  });
});
