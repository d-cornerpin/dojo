// The commit hook's byte check reads the staged content, not the working file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHECK = fileURLToPath(new URL('../check-bytes.mjs', import.meta.url));

test('a bad byte that is staged but gone from disk is refused', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'bytes-'));
  try {
    const git = (...a) => execFileSync('git', a, { cwd: repo });
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'const a = "\u0000";\n');
    git('add', 'a.ts');
    fs.rmSync(path.join(repo, 'a.ts'));
    const r = spawnSync(process.execPath, [CHECK, '--staged'], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a\.ts: byte 0x00/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
