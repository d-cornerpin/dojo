// Makes the run's throwaway home root and removes it after (DOJO_TEST_HOME_KEEP=1 keeps it). Runs once, in the
// main process; `vitest.setup.ts` carves each worker's home out of it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function root(): string {
  const declared = process.env.DOJO_TEST_HOME_ROOT;
  if (declared && declared !== '') return declared;
  return path.join(os.tmpdir(), 'dojo-test-homes', `run-${process.pid}-${Date.now().toString(36)}`);
}

export function setup(): void {
  const dir = root();
  process.env.DOJO_TEST_HOME_ROOT = dir;
  fs.mkdirSync(dir, { recursive: true });
  // The main process gets a home under the root too, so nothing it loads reaches the real one.
  const own = path.join(dir, 'runner');
  fs.mkdirSync(path.join(own, '.dojo'), { recursive: true });
  process.env.DOJO_HOME = own;
}

export function teardown(): void {
  if (process.env.DOJO_TEST_HOME_KEEP === '1') {
    process.stdout.write(`\n[dojo] test homes kept at ${root()}\n`);
    return;
  }
  const dir = root();
  // Removes only the run's own root: the one declared or made above.
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A leftover temp tree is a nuisance, never a reason to fail a green run.
  }
}
