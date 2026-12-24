// One test home root per `vitest run`, computed here because this file is evaluated once and a setup file once per
// worker. DOJO_TEST_HOME_ROOT pins the location; DOJO_TEST_HOME_KEEP=1 leaves the tree behind.

import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const runRoot =
  process.env.DOJO_TEST_HOME_ROOT && process.env.DOJO_TEST_HOME_ROOT !== ''
    ? process.env.DOJO_TEST_HOME_ROOT
    : path.join(os.tmpdir(), 'dojo-test-homes', `run-${process.pid}-${Date.now().toString(36)}`);

// The global setup runs in THIS process and reads the same variable.
process.env.DOJO_TEST_HOME_ROOT = runRoot;

export default defineConfig({
  test: {
    globalSetup: ['./vitest.global-setup.ts'],
    setupFiles: ['./vitest.setup.ts'],
    // Injected into every worker before its setup file runs. One time zone, so expected clock times hold anywhere.
    env: { DOJO_TEST_HOME_ROOT: runRoot, TZ: 'America/Los_Angeles' },
    // A hang detector, not a speed assertion: cold imports, migrations and source walks fit well inside it.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
