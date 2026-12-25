// The real release.sh in a scratch repository with a scratch remote; the build, the gates and GitHub are
// stand-ins. A refused release commit leaves the version as it was, and a release cut off between its commit
// and its tag goes on when run again.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './safe-install-fixtures.js';

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'release-again-'));
const repo = path.join(home, 'repo');
const bin = path.join(home, 'bin');
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }); });

const put = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o755 });
};
const env = { HOME: home, PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` };
const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, env, encoding: 'utf-8' }).stdout.trim();

const BUILD = `#!/bin/sh
[ "$2" = build:package ] || exit 0
mkdir -p deploy/dist/zip/dojo-platform/platform/packages/server/dist
cp package.json deploy/dist/zip/dojo-platform/platform/
echo "require('http').createServer((q,r)=>r.end('ok')).listen(process.env.DOJO_PORT)" > deploy/dist/zip/dojo-platform/platform/packages/server/dist/index.js
(cd deploy/dist/zip && zip -qr ../dojo-platform.zip dojo-platform)
(cd deploy/dist && echo pkg > Agent-DOJO-Installer.pkg && shasum -a 256 dojo-platform.zip > dojo-platform.zip.sha256)
`;
const GATES = `const [, , , tier, phase] = process.argv;
if (tier === 'blocking') for (let i = 0; i < (phase === 'pre-build' ? 5 : 3); i++) console.log(['g' + i, 'deploy/checks/ok.mjs', '', 'gate', 'red'].join('\\x1f'));
`;

function scratchRepo(): void {
  for (const f of ['release.sh', 'version-rank.mjs']) put(path.join(repo, 'deploy', f), fs.readFileSync(path.join(REPO_ROOT, 'deploy', f), 'utf-8'));
  put(path.join(repo, 'deploy/checks/gate-manifest.mjs'), GATES);
  put(path.join(repo, 'deploy/checks/ok.mjs'), '');
  put(path.join(repo, 'deploy/checks/__tests__/ok.test.mjs'), '');
  put(path.join(repo, 'deploy/check-prefix-determinism.mjs'), '');
  put(path.join(repo, 'deploy/verify-release.sh'), '');
  put(path.join(repo, 'scripts/install-hooks.sh'), '');
  for (const d of ['packages/server', 'packages/dashboard', 'watchdog']) put(path.join(repo, d, '.keep'), '');
  put(path.join(repo, 'package.json'), '{\n  "version": "1.0.0"\n}\n');
  put(path.join(repo, 'package-lock.json'), '{\n  "version": "1.0.0"\n}\n');
  put(path.join(repo, '.gitignore'), 'deploy/dist\n');
  put(path.join(bin, 'npm'), BUILD);
  put(path.join(bin, 'npx'), '#!/bin/sh\n');
  put(path.join(bin, 'gh'), '#!/bin/sh\n[ "$1 $2" = "release view" ] && exit 1\nexit 0\n');
  put(path.join(home, 'notes.md'), 'Fixed: something plain.\n');
  spawnSync('git', ['init', '-q', '--bare', path.join(home, 'origin.git')], { env });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Release Bot');
  git('config', 'user.email', 'release@example.com');
  git('remote', 'add', 'origin', path.join(home, 'origin.git'));
  git('add', '.');
  git('commit', '-qm', 'start');
}

const release = () => {
  const r = spawnSync('/bin/bash', ['deploy/release.sh', '9.9.9', '--notes-file', path.join(home, 'notes.md')], { cwd: repo, env, encoding: 'utf-8', timeout: 90_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

describe('a release that stops at its commit can be run again', () => {
  it('leaves nothing staged when the commit is refused, and resumes one that was committed but not tagged', () => {
    scratchRepo();
    const hook = path.join(repo, '.git/hooks/pre-commit');
    put(hook, '#!/bin/sh\nexit 1\n');
    const refused = release();
    expect(refused.status, refused.out).not.toBe(0);
    expect(git('status', '--porcelain')).toBe('');

    fs.rmSync(hook);
    put(path.join(repo, 'package.json'), '{\n  "version": "9.9.9"\n}\n');
    put(path.join(repo, 'package-lock.json'), '{\n  "version": "9.9.9"\n}\n');
    git('commit', '-qam', 'release: v9.9.9');
    const resumed = release();
    expect(resumed.status, resumed.out).toBe(0);
    expect(git('tag', '--points-at', 'HEAD')).toBe('v9.9.9');
  }, 180_000);
});
