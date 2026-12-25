// A test run pointed at a folder of the developer's own cleans up what it made there and nothing else.

import { it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

it('keeps the other files of the folder DOJO_TEST_HOME_ROOT names', () => {
  const given = fs.mkdtempSync(path.join(process.env.DOJO_HOME as string, 'pointed-at-'));
  fs.writeFileSync(path.join(given, 'keep.txt'), 'not the run\'s');
  const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

  const run = spawnSync(process.execPath, [vitest, 'run', 'src/__tests__/outcome.test.ts'], {
    cwd: path.resolve(import.meta.dirname, '../..'),
    env: { ...process.env, DOJO_TEST_HOME_ROOT: given, DOJO_TEST_HOME_KEEP: '0' },
    encoding: 'utf8',
    timeout: 25_000,
  });

  expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  expect(fs.readdirSync(given)).toEqual(['keep.txt']);
});
