// ensure-system-deps.sh answers "can this imsg send?" (its bundle beside the real program, and a `send` command),
// and rebuilds an installed imsg that cannot. Every program here is a stand-in in a scratch folder.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/ensure-system-deps.sh');
const STAND_IN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../test-net-stand-in');
const PINNED = 'f97a116dc8dff0909a77d18d536a6d45d9bde9a5';
const BUNDLE = 'PhoneNumberKit_PhoneNumberKit.bundle';
// A helper whose bare `send` asks for a recipient (the command exists), and one built without its commands.
const CAN_SEND = '#!/bin/bash\n[ "$*" = send ] && { echo "Missing required option: --to"; exit 1; }\nexit 0\n';
const NO_SEND = '#!/bin/bash\n[ "$1" = --help ] && exit 0\necho "Unknown command \'$1\'"\nexit 1\n';
let home = '';
let binDir = '';

const write = (file: string, body: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body, { mode: 0o755 }); };
const stub = (name: string, body: string): void => write(path.join(binDir, name), `#!/bin/bash\n${body}\n`);
const run = (...args: string[]) => spawnSync('/bin/bash', [SCRIPT, ...args], {
  env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: home }, encoding: 'utf-8', timeout: 20_000,
});
const probe = (p: string): number | null => run('--check-imsg', p).status;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'imsg-probe-'));
  binDir = path.join(home, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('the one imsg probe', () => {
  it('passes a helper with its send command and its bundle beside it', () => {
    write(path.join(binDir, 'imsg'), CAN_SEND);
    fs.mkdirSync(path.join(binDir, BUNDLE));
    expect(probe(path.join(binDir, 'imsg'))).toBe(0);
  });

  it('fails a helper whose bundle is missing, though it runs', () => {
    write(path.join(binDir, 'imsg'), CAN_SEND);
    expect(probe(path.join(binDir, 'imsg'))).not.toBe(0);
  });

  it('fails a helper that answers --help but has no send command', () => {
    write(path.join(binDir, 'imsg'), NO_SEND);
    fs.mkdirSync(path.join(binDir, BUNDLE));
    expect(probe(path.join(binDir, 'imsg'))).not.toBe(0);
  });

  it('looks for the bundle beside the real program, not beside a link to it', () => {
    write(path.join(home, 'real', 'imsg'), CAN_SEND);
    fs.mkdirSync(path.join(home, 'real', BUNDLE));
    fs.symlinkSync(path.join(home, 'real', 'imsg'), path.join(binDir, 'imsg'));
    expect(probe(path.join(binDir, 'imsg'))).toBe(0);
    fs.rmSync(path.join(home, 'real', BUNDLE), { recursive: true });
    fs.mkdirSync(path.join(binDir, BUNDLE));
    expect(probe(path.join(binDir, 'imsg'))).not.toBe(0);
  });
});

describe('an installed imsg that cannot send', () => {
  it('is rebuilt at start-up and the new one, with its bundle, replaces it', () => {
    write(path.join(binDir, 'imsg'), CAN_SEND);   // runs, but no bundle beside it
    stub('brew', 'exit 0');
    stub('codesign', 'exit 0');
    stub('git', `if [ "$1" = clone ]; then d="\${@: -1}"; mkdir -p "$d/scripts"
  printf '#!/bin/bash\\nexit 0\\n' > "$d/scripts/generate-version.sh"; cp "$d/scripts/generate-version.sh" "$d/scripts/patch-deps.sh"
  chmod +x "$d/scripts/"*.sh; else echo ${PINNED}; fi`);
    // The build lays down a helper that can send, with its bundle, where swift puts them.
    stub('swift', `[ "$1" = build ] || exit 0
mkdir -p .build/release/${BUNDLE}; printf '%s' '${CAN_SEND.replace(/'/g, "'\\''")}' > .build/release/imsg; chmod +x .build/release/imsg`);
    // The suite's net puts its refusing stand-in first on a child's PATH; the script must find this one instead.
    const r = spawnSync('/bin/bash', ['-c', 'PATH="$1:/usr/bin:/bin" exec /bin/bash "$2"', 'run', binDir, SCRIPT], {
      env: { HOME: home }, encoding: 'utf-8', timeout: 20_000,
    });
    expect(r.stdout).toContain('INSTALLED:imsg');
    expect(fs.existsSync(path.join(binDir, BUNDLE))).toBe(true);
    expect(probe(path.join(binDir, 'imsg'))).toBe(0);
    expect(fs.existsSync(path.join(STAND_IN_DIR, BUNDLE)), 'the net\'s own stand-in is untouched').toBe(false);
  });
});
