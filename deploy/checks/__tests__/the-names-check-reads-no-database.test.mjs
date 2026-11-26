// The names check reads no Dojo database: an agent name in the box's database is not a needle, and the same name
// is found once its hash is in the real-name hash list. Run in a scratch checkout holding a copy of the check.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NAME = 'Quorvantle';
const COPIED = ['deploy/checks/check-no-personal-names.mjs', 'deploy/checks/fixture-names.mjs', 'deploy/checks/fixture-names.json',
  'packages/server/src/config/platform.ts', 'packages/server/src/report/repo.ts'];

test('a name in the box database is not reported, and the same name hashed into the list is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-names-nodb-'));
  try {
    const root = path.join(dir, 'repo');
    for (const rel of COPIED) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.copyFileSync(path.join(REPO, rel), path.join(root, rel)); }
    fs.writeFileSync(path.join(root, 'packages/server/src/example.ts'), `export const createdBy = '${NAME}';\n`);
    const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
    git('init', '-q'); git('add', '-A');
    const home = path.join(dir, 'home');
    fs.mkdirSync(path.join(home, '.dojo/data'), { recursive: true });
    execFileSync('sqlite3', [path.join(home, '.dojo/data/dojo.db'), `CREATE TABLE agents(id TEXT, name TEXT); CREATE TABLE config(key TEXT, value TEXT);
      INSERT INTO agents VALUES ('a1', '${NAME}'); INSERT INTO config VALUES ('owner_name', '${NAME}');`], { stdio: 'ignore' });
    const env = { ...process.env, DOJO_HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    delete env.DOJO_REAL_NAME_HASHES;
    const run = (extra) => spawnSync(process.execPath, ['deploy/checks/check-no-personal-names.mjs'], { cwd: root, encoding: 'utf8', env: { ...env, ...extra } });

    const unhashed = run({});
    assert.equal(unhashed.status, 0, `${unhashed.stdout}${unhashed.stderr}`);

    const hashes = path.join(dir, 'hashes.json');
    fs.writeFileSync(hashes, JSON.stringify({ sha256: [crypto.createHash('sha256').update(NAME.toLowerCase()).digest('hex')] }));
    const hashed = run({ DOJO_REAL_NAME_HASHES: hashes });
    assert.equal(hashed.status, 1, `${hashed.stdout}${hashed.stderr}`);
    assert.match(hashed.stderr, /packages\/server\/src\/example\.ts[\s\S]*known-real-name/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
