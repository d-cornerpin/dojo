// The compiled folders are emptied before a package is built: `tsc` never removes the output of a deleted source file.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './safe-install-fixtures.js';

describe('a package holds no file deleted from the source', () => {
  it('what an earlier build left is gone when the build starts', () => {
    const root = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'build-clean-'));
    try {
      const left = ['packages/server/dist/gone.js', 'packages/shared/dist/gone.js', 'packages/shared/tsconfig.tsbuildinfo'].map((f) => path.join(root, f));
      for (const f of left) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); }
      fs.mkdirSync(path.join(root, 'deploy'));
      fs.copyFileSync(path.join(REPO_ROOT, 'deploy', 'build-package.sh'), path.join(root, 'deploy', 'build-package.sh'));
      fs.mkdirSync(path.join(root, 'bin'));
      // The first build command stops the script: only what comes before it is under test.
      fs.writeFileSync(path.join(root, 'bin', 'npm'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const r = spawnSync('/bin/bash', [path.join(root, 'deploy', 'build-package.sh')], {
        env: { PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, HOME: root }, encoding: 'utf-8',
      });
      expect(r.status).not.toBe(0);
      expect(left.filter((f) => fs.existsSync(f))).toEqual([]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
