// restore-db.sh called only to read leaves a restore's half-made copy alone, and `--from` with no file
// name is a usage error, not a hang.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeBox, writeData, REPO_ROOT } from './safe-install-fixtures.js';

const box = makeBox('restore-read-');
afterAll(() => { fs.rmSync(box.home, { recursive: true, force: true }); });

const run = (args: string[]) => spawnSync('/bin/bash', [path.join(REPO_ROOT, 'deploy/scripts/restore-db.sh'), ...args], {
  env: { HOME: box.home, PATH: `${box.bin}:/usr/bin:/bin`, DOJO_PORT: '1' }, encoding: 'utf-8', timeout: 20_000,
});

describe('restore-db.sh without the lock', () => {
  it('listing and reading leave the copy a restore is making', () => {
    const data = path.join(box.dojo, 'data', 'dojo.db');
    writeData(data, ['209_a.sql']);
    fs.writeFileSync(`${data}.placing`, 'half a copy');
    expect(run(['--list']).status).toBe(0);
    expect(run(['--read', data, 'SELECT COUNT(*) FROM _migrations']).stdout.trim()).toBe('1');
    expect(fs.existsSync(`${data}.placing`)).toBe(true);
  });

  it('--from with nothing after it says so and ends', () => {
    const r = run(['--from']);
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('--from needs');
  });
});
