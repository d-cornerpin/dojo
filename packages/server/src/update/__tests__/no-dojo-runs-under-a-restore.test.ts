// The real scripts against a scratch HOME with a stub `launchctl`: start.sh starts nothing while a restore,
// install or rollback holds the lock, and restore-db.sh asks again, after its confirmation, whether a Dojo runs.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { makeBox, writeData, REPO_ROOT, type Box } from './safe-install-fixtures.js';

let box: Box;
afterEach(() => { fs.rmSync(box.home, { recursive: true, force: true }); });

const run = (script: string, args: string[] = []) => {
  const r = spawnSync('/bin/bash', [path.join(REPO_ROOT, 'deploy/scripts', script), ...args], {
    env: { HOME: box.home, PATH: `${box.bin}:/usr/bin:/bin:/usr/sbin`, DOJO_PORT: '1' }, encoding: 'utf-8', timeout: 30_000,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

describe('no Dojo runs under a restore', () => {
  it('start.sh starts nothing while the lock is held by a living process', () => {
    box = makeBox('start-under-restore-');
    for (const name of ['platform', 'watchdog']) fs.writeFileSync(path.join(box.home, 'Library', 'LaunchAgents', `com.dojo.${name}.plist`), '');
    fs.mkdirSync(path.join(box.dojo, 'rollback.lock'));
    fs.writeFileSync(path.join(box.dojo, 'rollback.lock', 'pid'), String(process.pid));
    const r = run('start.sh');
    expect(r.status).toBe(1);
    expect(r.out).toContain('Start Dojo when it has finished');
    expect(fs.existsSync(path.join(box.home, 'launchctl.log'))).toBe(false);
  });

  it('a Dojo started after the first look stops the restore before anything changes', () => {
    box = makeBox('started-mid-restore-');
    // launchd lists the platform only from the second look on.
    fs.writeFileSync(path.join(box.bin, 'launchctl'),
      `#!/bin/sh\n[ -f "${box.home}/looked" ] && printf '1\\t0\\tcom.dojo.platform\\n'\ntouch "${box.home}/looked"\nexit 0\n`, { mode: 0o755 });
    const data = path.join(box.dojo, 'data', 'dojo.db');
    const copy = path.join(box.home, 'copy.db');
    writeData(data, ['209_a.sql', '210_b.sql']);
    writeData(copy, ['209_a.sql']);
    const r = run('restore-db.sh', ['--from', copy, '--yes']);
    expect(r.status).toBe(1);
    expect(r.out).toContain('started in the meantime');
    const db = new Database(data, { readonly: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM _migrations').get()).toEqual({ n: 2 });
    db.close();
  });
});
