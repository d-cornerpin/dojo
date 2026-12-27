// The uninstaller saved only dojo.db, secrets.yaml, prompts/ and techniques/ and then deleted all of
// ~/.dojo, so uploads/ (and the rest of data/, memory files, custom voice imports, loose technique
// scripts) were lost. Now every user-data folder is copied into the dojo-backup-* folder first, and
// if any of it cannot be copied nothing is removed. The uninstaller's own backup_user_data runs, in a
// scratch HOME (the whole script removes /Applications/DOJO.app).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../deploy/scripts');
let scratch = '';
let dojo = '';

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'uninstall-data-'));
  dojo = path.join(scratch, '.dojo');
  const put = (rel: string, body: string): void => {
    fs.mkdirSync(path.dirname(path.join(dojo, rel)), { recursive: true });
    fs.writeFileSync(path.join(dojo, rel), body);
  };
  put('secrets.yaml', 'jwt_secret: x\n');
  put('uploads/a/photo.png', 'png');
  put('data/notes.json', '{}');
  put('memory/m.md', 'memory');
  put('voice/custom/mine.wav', 'wav');
  for (const d of ['models', 'phonon', 'moonshine', 'smart-turn', 'kokoro']) put(`voice/${d}/big.bin`, 'weights');
  put('tools/build_deck.py', 'print(1)');
  put('tools/doc.md', 'regenerated');
  put('tools/mine/helper.py', 'print(2)');
  put('data/dojo.sqlite', 'legacy-db');
  put('data/sub/deep.json', '{}');
  put('voice/imports/other.mp3', 'mp3');
  put('browser-profiles/agent/account.sealed', 'sealed');
  put('platform/package.json', '{}');
  put('platform.backup-3.1.17/package.json', '{}');
  put('platform.partial-3.1.18-123/package.json', '{}');
  fs.mkdirSync(path.join(dojo, 'rollback.lock.takeover'));
  put('watchdog/index.js', '//');
  put('logs/x.log', 'log');
});
afterEach(() => { fs.rmSync(scratch, { recursive: true, force: true }); });

function runBlock(extraPath = ''): { status: number | null; out: string; backup: string | null } {
  const cut = `DOJO_DIR="$HOME/.dojo"\nLAUNCH_DIR="$HOME/Library/LaunchAgents"\nsource "${SCRIPTS}/lib.sh"\nsource "${SCRIPTS}/install-steps.sh"\nbackup_user_data || exit 1\necho BLOCK_PASSED`;
  const r = spawnSync('/bin/bash', ['-c', cut], {
    env: { PATH: `${extraPath}${extraPath ? ':' : ''}/usr/bin:/bin`, HOME: scratch }, encoding: 'utf-8', timeout: 20_000,
  });
  const dirs = fs.readdirSync(scratch).filter((n) => n.startsWith('dojo-backup-'));
  return { status: r.status, out: `${r.stdout}${r.stderr}`, backup: dirs[0] ? path.join(scratch, dirs[0]) : null };
}

describe('the uninstaller keeps the person\'s uploads and other data', () => {
  it('copies uploads, other data files, memory files, custom voices and loose technique scripts', () => {
    const { status, out, backup } = runBlock();
    expect(status).toBe(0);
    expect(out).toContain('BLOCK_PASSED');
    expect(backup).not.toBeNull();
    const has = (rel: string): boolean => fs.existsSync(path.join(backup!, rel));
    expect(has('uploads/a/photo.png')).toBe(true);
    expect(has('data/notes.json')).toBe(true);
    expect(has('memory/m.md')).toBe(true);
    expect(has('voice/custom/mine.wav')).toBe(true);
    expect(has('tools/build_deck.py')).toBe(true);
    expect(has('secrets.yaml')).toBe(true);
  });

  it('keeps ALL owner data: the whole data folder, every voice file but re-downloadable models, whole tools folder, remembered sign-ins', () => {
    const { backup } = runBlock();
    const has = (rel: string): boolean => fs.existsSync(path.join(backup!, rel));
    expect(has('data/dojo.sqlite')).toBe(true);
    expect(has('data/sub/deep.json')).toBe(true);
    expect(has('voice/imports/other.mp3')).toBe(true);
    expect(has('tools/mine/helper.py')).toBe(true);
    expect(has('tools/doc.md')).toBe(true);
    expect(has('browser-profiles/agent/account.sealed')).toBe(true);
  });

  it('does not copy app code, update backups, logs, re-downloadable models or regenerated docs', () => {
    const { backup } = runBlock();
    const has = (rel: string): boolean => fs.existsSync(path.join(backup!, rel));
    expect(has('platform')).toBe(false);
    expect(has('platform.backup-3.1.17')).toBe(false);
    expect(has('platform.partial-3.1.18-123')).toBe(false);
    expect(has('rollback.lock.takeover')).toBe(false);
    expect(has('watchdog')).toBe(false);
    expect(has('logs')).toBe(false);
    for (const d of ['models', 'phonon', 'moonshine', 'smart-turn', 'kokoro']) expect(has(`voice/${d}`)).toBe(false);
  });

  it('refuses to remove anything, and says which folder, when the uploads cannot be copied', () => {
    const bin = path.join(scratch, 'shim');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'cp'),
      '#!/bin/bash\nfor a in "$@"; do case "$a" in */uploads) exit 1;; esac; done\nexec /bin/cp "$@"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'launchctl'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });   // the refusal restarts services: never the real launchd
    const { status, out } = runBlock(bin);
    expect(status).toBe(1);
    expect(out).toContain('uploads');
    expect(out).toContain('nothing was removed');
    expect(out).not.toContain('BLOCK_PASSED');
  });
});
