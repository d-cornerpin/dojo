// The names check reads the live roster through the one reader in fixture-names.mjs: a stopped database
// in a folder whose name needs URI escaping is read, and the check's own self-test (a stopped WAL
// database is read, an unreadable one refuses naming its path, a missing one falls back) passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readLiveRoster } from '../fixture-names.mjs';

const CHECK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'check-no-personal-names.mjs');

test('a stopped database in a folder named with # and ? gives its roster', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo roster #1?-'));
  try {
    const db = path.join(dir, 'dojo.db');
    execFileSync('sqlite3', [db, "PRAGMA journal_mode=wal; CREATE TABLE agents(name); INSERT INTO agents VALUES ('Aaaa');"], { stdio: 'ignore' });
    for (const x of ['-wal', '-shm']) fs.rmSync(db + x, { force: true });
    assert.deepEqual(readLiveRoster(db), ['Aaaa']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the names check's self-test of its roster reads passes", () => {
  // An empty home, so the check never reads a live Dojo's database.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-names-home-'));
  try {
    const r = spawnSync(process.execPath, [CHECK, '--self-test'], { encoding: 'utf8', env: { ...process.env, DOJO_HOME: home } });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
