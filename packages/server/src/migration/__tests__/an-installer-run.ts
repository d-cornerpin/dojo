// Writes the installer for one declared manifest and runs it, with stand-ins for the package tools.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { DependencyManifest } from '../../techniques/dependencies.js';
import { buildCombinedInstaller } from '../dependency-script.js';

export const techniques: Array<{ name: string; directory_path: string }> = [];

export function runInstaller(
  declared: Array<{ name: string; manifest: Partial<DependencyManifest> }>,
  failing = '',
  before: () => void = () => {},
): { status: number | null; output: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'installer-'));
  techniques.length = 0;
  declared.forEach(({ name, manifest }, i) => {
    const dir = path.join(home, '.dojo', 'techniques', `t${i}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'dependencies.json'), JSON.stringify(manifest));
    techniques.push({ name, directory_path: dir });
  });
  before();
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  for (const tool of ['npm', 'pip3', 'gem', 'cargo', 'go']) {
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "ran ${tool} $*"\n[ "${tool}" != "${failing}" ]\n`, { mode: 0o755 });
  }
  // A curl that has written half the file when it fails, and makes a folder only when asked to.
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in --create-dirs) make=1;; -o) out="$2"; shift;; esac; shift; done
[ -n "$make" ] && mkdir -p "$(dirname "$out")"
echo half > "$out"
[ curl != "${failing}" ]
`, { mode: 0o755 });
  const script = path.join(home, 'setup.sh');
  fs.writeFileSync(script, buildCombinedInstaller());
  const run = spawnSync('bash', [script], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf-8' });
  return { status: run.status, output: run.stdout + run.stderr };
}
