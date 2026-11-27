// status.sh calls a service running only when launchd lists that exact name with a pid. A scratch HOME
// with a stub launchctl and a stub curl; nothing real is read.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../deploy/scripts');
let home = '';

function status(listing: string): string {
  fs.writeFileSync(path.join(home, 'bin', 'launchctl'), `#!/bin/sh\n[ "$1" = list ] && printf '${listing}'\nexit 0\n`, { mode: 0o755 });
  const r = spawnSync('/bin/bash', [path.join(SCRIPTS, 'status.sh')], {
    env: { PATH: `${path.join(home, 'bin')}:/usr/bin:/bin`, HOME: home }, encoding: 'utf-8',
  });
  return `${r.stdout}${r.stderr}`;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'status-sh-'));
  fs.mkdirSync(path.join(home, 'bin'));
  fs.writeFileSync(path.join(home, 'bin', 'curl'), '#!/bin/sh\nexit 7\n', { mode: 0o755 });
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('the status script reads each service by its exact name', () => {
  it('a longer name that contains the platform name is not the platform', () => {
    const out = status('PID\\tStatus\\tLabel\\n77\\t0\\tcom.dojo.platform.old\\n88\\t0\\tcom.dojo.watchdog\\n');
    expect(out).toContain('Platform:  ❌ Not running');
    expect(out).toContain('Watchdog:  ✅ Running (PID: 88)');
  });

  it('a listed service with a pid is running, one listed with no pid is not', () => {
    const out = status('PID\\tStatus\\tLabel\\n123\\t0\\tcom.dojo.platform\\n-\t0\\tcom.dojo.watchdog\\n');
    expect(out).toContain('Platform:  ✅ Running (PID: 123)');
    expect(out).toContain('Watchdog:  ❌ Not running');
  });
});
