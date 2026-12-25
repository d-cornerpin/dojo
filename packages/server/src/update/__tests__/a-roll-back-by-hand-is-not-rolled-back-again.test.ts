// rollback.sh, run by hand on a new version that keeps crashing, leaves the record of a chosen restore, so the
// watchdog does not take the restored version for the failed update and go back a second time.
import { it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { makeBox, makeTree, runRollbackSh, versionAt, type Box } from './safe-install-fixtures.js';
import { decideAutoRollback, readMarker } from '../../../../../watchdog/src/auto-rollback.js';

let b: Box;
afterEach(() => { fs.rmSync(b.home, { recursive: true, force: true }); });

it('marks the restore before Dojo starts again', () => {
  b = makeBox('rollback-by-hand-');
  makeTree(b.platform, '3.5.0');
  const backupDir = makeTree(path.join(b.dojo, 'platform.backup-3.4.1'), '3.4.1');
  const marker = path.join(b.dojo, 'update-state.json');
  fs.writeFileSync(marker, JSON.stringify({
    phase: 'booting-new', targetVersion: '3.5.0', backupDir, bootAttempts: 3, firstBootAt: new Date().toISOString(), rollbackCount: 0,
  }, null, 2));
  expect(decideAutoRollback(readMarker(marker), Date.now())).toEqual({ action: 'rollback' });

  const r = runRollbackSh(b);
  expect(r.code, r.out).toBe(0);
  expect(versionAt(b.platform)).toBe('3.4.1');
  expect(readMarker(marker)?.phase).toBe('booting-restore');
  expect(decideAutoRollback(readMarker(marker), Date.now())).toEqual({ action: 'none' });
});
