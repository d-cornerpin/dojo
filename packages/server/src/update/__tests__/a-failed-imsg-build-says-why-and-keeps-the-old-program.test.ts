// ensure-system-deps.sh rebuilds a broken imsg; when the repair fails, its failure line says why, the program in
// place is left exactly as it was, and no temporary build is left behind.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/ensure-system-deps.sh');
const PINNED = 'f97a116dc8dff0909a77d18d536a6d45d9bde9a5';
const BROKEN = '#!/bin/bash\nexit 1\n';
let home = '';
let binDir = '';
let tmp = '';
const BUNDLE = 'PhoneNumberKit_PhoneNumberKit.bundle';
const CAN_SEND = '#!/bin/bash\n[ "$*" = send ] && { echo "Missing required option: --to"; exit 1; }\nexit 0\n';
// The suite's net puts its refusing stand-in first on a child's PATH; the script must find this one instead.
const ARGS = ['-c', 'PATH="$1:/usr/bin:/bin" exec /bin/bash "$2"', 'run'];
const run = () => spawnSync('/bin/bash', [...ARGS, binDir, SCRIPT], { env: { HOME: home, TMPDIR: tmp }, encoding: 'utf-8', timeout: 20_000 });
const buildsAHelper = () => stub('swift', `[ "$1" = build ] || exit 0
mkdir -p .build/release/${BUNDLE}; printf '%s' '${CAN_SEND.replace(/'/g, "'\\''")}' > .build/release/imsg; chmod +x .build/release/imsg`);

function stub(name: string, body: string): void {
  fs.writeFileSync(path.join(binDir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'imsg-build-'));
  binDir = path.join(home, 'bin');
  tmp = path.join(home, 'tmp');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(binDir, 'imsg'), BROKEN, { mode: 0o755 });
  stub('brew', 'exit 0');
  // The clone lays down the two helper scripts the build runs; rev-parse reports the pinned commit.
  stub('codesign', 'exit 0');
  stub('git', `echo git >> "${home}/git-ran"; if [ "$1" = clone ]; then d="\${@: -1}"; mkdir -p "$d/scripts"
  printf '#!/bin/bash\\nexit 0\\n' > "$d/scripts/generate-version.sh"; cp "$d/scripts/generate-version.sh" "$d/scripts/patch-deps.sh"
  chmod +x "$d/scripts/"*.sh; else echo ${PINNED}; fi`);
  stub('swift', '[ "$1" = build ] || exit 0\necho "ld: symbol(s) not found for architecture x86_64"\necho "error: linker command failed"\nexit 1');
});

afterEach(() => { fs.chmodSync(binDir, 0o755); fs.rmSync(home, { recursive: true, force: true }); });

describe('a failed imsg build', () => {
  it('names the build error and leaves the program in place untouched', () => {
    const r = run();
    expect(r.stdout).toContain('the build failed (error: linker command failed)');
    expect(r.stdout).toContain('The program in place is unchanged');
    expect(r.stdout).toContain('FAILED:imsg');
    expect(r.stdout).not.toContain('INSTALLED:imsg');
    expect(fs.readFileSync(path.join(binDir, 'imsg'), 'utf-8')).toBe(BROKEN);
    expect(fs.readdirSync(tmp), 'the temporary build is removed').toEqual([]);
  });

  it('names the folder that cannot be written, and does not download or build', () => {
    fs.chmodSync(binDir, 0o555);
    const r = run();
    expect(r.stdout).toContain(`FAILED:imsg the folder ${binDir} cannot be written by this Mac user`);
    expect(fs.existsSync(path.join(home, 'git-ran'))).toBe(false);
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it('puts the old program back when the swap fails part way', () => {
    buildsAHelper();
    stub('mv', 'case "$1" in */.imsg-new/imsg) exit 1;; esac; exec /bin/mv "$@"');
    const r = run();
    expect(r.stdout).toContain('FAILED:imsg it could not be moved into');
    expect(fs.readFileSync(path.join(binDir, 'imsg'), 'utf-8')).toBe(BROKEN);
    expect(fs.readdirSync(binDir).filter((n) => n.startsWith('.') || n.endsWith('.bundle'))).toEqual([]);
  });

  it('a run ended mid-build ends the build itself and leaves no temporary build behind', async () => {
    // A build that never ends unless it is killed.
    stub('swift', `[ "$1" = build ] || exit 0\necho $$ > "${home}/building"; exec sleep 100000`);
    const child = spawn('/bin/bash', [...ARGS, binDir, SCRIPT], { env: { HOME: home, TMPDIR: tmp } });
    const pidFile = path.join(home, 'building');
    while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8').trim()) await new Promise((r) => setTimeout(r, 20));
    const build = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(fs.readdirSync(tmp)).toHaveLength(1);
    child.kill('SIGTERM');
    await new Promise((r) => child.on('exit', r));
    expect(fs.readdirSync(tmp)).toEqual([]);
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(build, 0), 'the build is ended').toThrow();
  });
});
