// The rollback script's refusal on a box with no earlier version prints no long dash.
import { it, expect } from 'vitest';
import fs from 'node:fs';
import { makeBox, runRollbackSh } from './safe-install-fixtures.js';

it('a box with no saved copy is told so in words without the long dash', () => {
  const box = makeBox('rollback-dash-');
  try {
    const r = runRollbackSh(box);
    expect(r.code).toBe(1);
    expect(r.out).toContain('nothing to roll back to');
    expect(r.out).not.toContain(String.fromCharCode(0x2014));
  } finally {
    fs.rmSync(box.home, { recursive: true, force: true });
  }
});
