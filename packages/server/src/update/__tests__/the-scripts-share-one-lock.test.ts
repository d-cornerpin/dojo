// rollback.sh and restore-db.sh take the one lock in lib.sh: while a live process holds it, each refuses
// and changes nothing; with the lock free, rollback.sh's read-only target mode still runs. A scratch HOME
// with a stub launchctl that lists nothing; nothing real is touched.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../deploy/scripts');
let home = '';

function run(script: string, args: string[]): { status: number | null; out: string } {
  const r = spawnSync('/bin/bash', [path.join(SCRIPTS, script), ...args], {
    env: { PATH: `${path.join(home, 'bin')}:/usr/bin:/bin`, HOME: home, DOJO_PORT: '1' }, encoding: 'utf-8',
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'one-lock-'));
  fs.mkdirSync(path.join(home, 'bin'));
  fs.writeFileSync(path.join(home, 'bin', 'launchctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.mkdirSync(path.join(home, '.dojo', 'platform'), { recursive: true });
  fs.mkdirSync(path.join(home, '.dojo', 'platform.backup-3.4.0'));
  fs.writeFileSync(path.join(home, '.dojo', 'platform.backup-3.4.0', 'package.json'), '{"version":"3.4.0"}');
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('the scripts share one lock', () => {
  it('a lock held by a live process makes both rollback.sh and restore-db.sh refuse', () => {
    const lock = path.join(home, '.dojo', 'rollback.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    const rollback = run('rollback.sh', []);
    expect(rollback.status).toBe(1);
    expect(rollback.out).toContain('another install or rollback is already in progress');
    const restore = run('restore-db.sh', ['--latest', '--yes']);
    expect(restore.status).toBe(1);
    expect(restore.out).toContain('another restore, install or rollback is running');
    expect(fs.readFileSync(path.join(lock, 'pid'), 'utf-8')).toBe(String(process.pid));
    expect(fs.existsSync(path.join(home, '.dojo', 'platform.backup-3.4.0'))).toBe(true);
  });

  it('with the lock free, the read-only target mode names the backup and takes no lock', () => {
    const r = run('rollback.sh', ['--print-target']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('platform.backup-3.4.0');
    expect(fs.existsSync(path.join(home, '.dojo', 'rollback.lock'))).toBe(false);
  });
});
