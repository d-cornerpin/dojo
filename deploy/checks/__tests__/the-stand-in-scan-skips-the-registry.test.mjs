// The stand-in scan reads the tracked tree but not the registry of stand-ins itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { trackedTextFiles } from '../fixture-names.mjs';

test('the stand-in scan skips the registry file itself', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-914-tree-'));
  try {
    const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    fs.mkdirSync(path.join(root, 'deploy/checks'), { recursive: true });
    fs.writeFileSync(path.join(root, 'deploy/checks/fixture-names.json'), '{"standIns":["Zergo"]}');
    fs.writeFileSync(path.join(root, 'other.txt'), 'x');
    git('add', '-A');
    const rels = trackedTextFiles(root).map((f) => f.rel);
    assert.deepEqual(rels, ['other.txt']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
