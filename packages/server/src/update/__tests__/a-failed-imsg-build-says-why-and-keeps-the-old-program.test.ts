// ensure-system-deps.sh rebuilds a broken imsg; when the build fails, its failure line names the build tool's
// own error and the broken program in place is left exactly as it was.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/ensure-system-deps.sh');
const PINNED = 'f97a116dc8dff0909a77d18d536a6d45d9bde9a5';
const BROKEN = '#!/bin/bash\nexit 1\n';
let home = '';
let binDir = '';

function stub(name: string, body: string): void {
  fs.writeFileSync(path.join(binDir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'imsg-build-'));
  binDir = path.join(home, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'imsg'), BROKEN, { mode: 0o755 });
  stub('brew', 'exit 0');
  // The clone lays down the two helper scripts the build runs; rev-parse reports the pinned commit.
  stub('git', `if [ "$1" = clone ]; then d="\${@: -1}"; mkdir -p "$d/scripts"
  printf '#!/bin/bash\\nexit 0\\n' > "$d/scripts/generate-version.sh"; cp "$d/scripts/generate-version.sh" "$d/scripts/patch-deps.sh"
  chmod +x "$d/scripts/"*.sh; else echo ${PINNED}; fi`);
  stub('swift', '[ "$1" = build ] || exit 0\necho "ld: symbol(s) not found for architecture x86_64"\necho "error: linker command failed"\nexit 1');
});

afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('a failed imsg build', () => {
  it('names the build error and leaves the program in place untouched', () => {
    // The suite's net puts its refusing stand-in first on a child's PATH; the script must find this one instead.
    const r = spawnSync('/bin/bash', ['-c', 'PATH="$1:/usr/bin:/bin" exec /bin/bash "$2"', 'run', binDir, SCRIPT], {
      env: { HOME: home },
      encoding: 'utf-8',
      timeout: 20_000,
    });
    expect(r.stdout).toContain('the build failed (error: linker command failed)');
    expect(r.stdout).toContain('The program in place is unchanged');
    expect(r.stdout).toContain('FAILED:imsg');
    expect(r.stdout).not.toContain('INSTALLED:imsg');
    expect(fs.readFileSync(path.join(binDir, 'imsg'), 'utf-8')).toBe(BROKEN);
  });
});
