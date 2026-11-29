// The names check reads no Dojo database: a word in the box's database is not a needle, and the same word
// is found once it is the checkout's own git identity. Run in a scratch checkout holding a copy of the check.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WORD = 'Lorem';
const COPIED = ['deploy/checks/check-no-personal-names.mjs', 'packages/server/src/config/platform.ts', 'packages/server/src/report/repo.ts'];

test('a word in the box database is not reported, and the same word as the git identity is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-names-nodb-'));
  try {
    const root = path.join(dir, 'repo');
    for (const rel of COPIED) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.copyFileSync(path.join(REPO, rel), path.join(root, rel)); }
    fs.writeFileSync(path.join(root, 'packages/server/src/example.ts'), `export const createdBy = '${WORD}';\n`);
    const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
    git('init', '-q'); git('add', '-A');
    const home = path.join(dir, 'home');
    fs.mkdirSync(path.join(home, '.dojo/data'), { recursive: true });
    execFileSync('sqlite3', [path.join(home, '.dojo/data/dojo.db'), `CREATE TABLE agents(id TEXT, name TEXT); CREATE TABLE config(key TEXT, value TEXT);
      INSERT INTO agents VALUES ('a1', '${WORD}'); INSERT INTO config VALUES ('owner_name', '${WORD}');`], { stdio: 'ignore' });
    const env = { ...process.env, DOJO_HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const run = () => spawnSync(process.execPath, ['deploy/checks/check-no-personal-names.mjs'], { cwd: root, encoding: 'utf8', env });

    const fromDb = run();
    assert.equal(fromDb.status, 0, `${fromDb.stdout}${fromDb.stderr}`);

    git('config', 'user.name', WORD);
    const fromGit = run();
    assert.equal(fromGit.status, 1, `${fromGit.stdout}${fromGit.stderr}`);
    assert.match(fromGit.stderr, /packages\/server\/src\/example\.ts[\s\S]*derived-identity/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
