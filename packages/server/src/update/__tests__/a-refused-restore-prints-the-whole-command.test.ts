// The real restore-db.sh against a scratch HOME where a Dojo runs: the line it gives to run again keeps every
// argument, quoted so it can be pasted.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeBox, REPO_ROOT } from './safe-install-fixtures.js';

const box = makeBox('restore-refused-');
afterAll(() => { fs.rmSync(box.home, { recursive: true, force: true }); });

describe('a restore refused because Dojo is running', () => {
  it('prints the command with its own arguments', () => {
    fs.writeFileSync(path.join(box.bin, 'launchctl'), "#!/bin/sh\nprintf '1\\t0\\tcom.dojo.platform\\n'\n", { mode: 0o755 });
    const r = spawnSync('/bin/bash', [path.join(REPO_ROOT, 'deploy/scripts/restore-db.sh'), '--from', '/old copies/a.db', '--yes'], {
      env: { HOME: box.home, PATH: `${box.bin}:/usr/bin:/bin`, DOJO_PORT: '1' }, encoding: 'utf-8', timeout: 20_000,
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('~/.dojo/scripts/restore-db.sh --from /old\\ copies/a.db --yes\n');
  });
});
