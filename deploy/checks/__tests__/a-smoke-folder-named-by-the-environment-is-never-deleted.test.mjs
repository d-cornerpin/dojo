// An early exit of the release script never deletes a folder named by the caller's SMOKE_DIR.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseScratch } from './release-scratch.mjs';

test('a folder named by SMOKE_DIR survives an early refusal', () => {
  const keep = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-keep-'));
  const box = releaseScratch({ branch: 'main', stable: '3.4.1', released: [] });
  try {
    const r = box.run(['3.5'], { SMOKE_DIR: keep });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Base version must be X\.Y\.Z/);
    assert.equal(fs.existsSync(keep), true);
    assert.equal(box.ghCalls(), '');
  } finally { box.clean(); fs.rmSync(keep, { recursive: true, force: true }); }
});
