// Fills the run's throwaway home root (made by `vitest.config.ts`) and removes it after (DOJO_TEST_HOME_KEEP=1 keeps it). Runs once, in the
// main process; `vitest.setup.ts` carves each worker's home out of it.

import fs from 'node:fs';
import path from 'node:path';

const root = (): string => process.env.DOJO_TEST_HOME_ROOT as string;

export function setup(): void {
  // The main process gets a home under the root too, so nothing it loads reaches the real one.
  const own = path.join(root(), 'runner');
  fs.mkdirSync(path.join(own, '.dojo'), { recursive: true });
  process.env.DOJO_HOME = own;
}

export function teardown(): void {
  if (process.env.DOJO_TEST_HOME_KEEP === '1') {
    process.stdout.write(`\n[dojo] test homes kept at ${root()}\n`);
    return;
  }
  try {
    fs.rmSync(root(), { recursive: true, force: true });
  } catch {
    // A leftover temp tree is a nuisance, never a reason to fail a green run.
  }
}
