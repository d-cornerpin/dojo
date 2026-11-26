// rollback.sh: a second TERM that lands while the exit step is loading the services again must not
// stop that reload, so both services end up listed. The REAL script runs against a scratch HOME with a
// stateful stub `launchctl`; the first two `load` calls each sleep 2s so a signal can land in them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..'), 'deploy/scripts/rollback.sh');
let home: string; let dojo: string; let bin: string; let state: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'rb-second-signal-'));
  dojo = path.join(home, '.dojo'); bin = path.join(home, 'bin'); state = path.join(home, 'ls');
  fs.mkdirSync(path.join(home, 'Library', 'LaunchAgents'), { recursive: true });
  fs.mkdirSync(dojo, { recursive: true }); fs.mkdirSync(bin); fs.mkdirSync(state);
  for (const s of ['platform', 'watchdog']) {
    fs.writeFileSync(path.join(home, 'Library', 'LaunchAgents', `com.dojo.${s}.plist`), '');
    fs.writeFileSync(path.join(state, s), '');
  }
  fs.writeFileSync(path.join(bin, 'launchctl'), [
    '#!/bin/bash',
    `S="${state}"`,
    'lab() { b="${1##*/}"; b="${b%.plist}"; echo "${b##*.}"; }',
    'case "$1" in',
    '  list) for l in "$S"/*; do [ -e "$l" ] && printf "1\\t0\\tcom.dojo.%s\\n" "$(basename "$l")"; done; exit 0 ;;',
    `  load) n=$(( $(cat "${home}/loads" 2>/dev/null || echo 0) + 1 )); echo $n > "${home}/loads"; if [ $n -le 2 ]; then touch "${home}/block.$n"; sleep 2; fi ;;`,
    'esac',
    'case "$1" in',
    '  unload) rm -f "$S/$(lab "$2")" ;;',
    '  load) touch "$S/$(lab "$2")" ;;',
    'esac',
    'exit 0', '',
  ].join('\n'), { mode: 0o755 });
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

function makeBuild(dir: string, version: string): void {
  fs.mkdirSync(path.join(dir, 'packages', 'server', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'dojo-platform', version }));
  fs.writeFileSync(path.join(dir, 'packages', 'server', 'dist', 'index.js'), '// build\n');
}
const env = (): NodeJS.ProcessEnv => ({ ...process.env, HOME: home, DOJO_HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` });
const loaded = (s: string): boolean => fs.existsSync(path.join(state, s));

async function waitFor(file: string): Promise<void> {
  for (let i = 0; i < 250 && !fs.existsSync(path.join(home, file)); i++) await new Promise((r) => setTimeout(r, 20));
  expect(fs.existsSync(path.join(home, file))).toBe(true);
}

describe('a second stop during Roll Back still loads both services', () => {
  it('a TERM during the first load, then a TERM during the exit step reload, ends with both services listed', async () => {
    makeBuild(path.join(dojo, 'platform'), '3.1.18');
    makeBuild(path.join(dojo, 'platform.backup-3.1.17'), '3.1.17');
    const child = spawn('bash', [SCRIPT], { env: env(), stdio: 'ignore', detached: true });
    const closed = new Promise<void>((r) => child.on('close', () => r()));
    await waitFor('block.1');
    process.kill(child.pid!, 'SIGTERM');
    await waitFor('block.2');
    process.kill(child.pid!, 'SIGTERM');
    await closed;
    expect(loaded('platform')).toBe(true);
    expect(loaded('watchdog')).toBe(true);
  }, 15000);
});
