// rollback.sh, run for real: a second roll back goes further back than the recorded data copy does, so the copy
// is not installed over a build that could not start on it.
import { it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { makeBox, makeTreeWithSteps, levelDb, whichDb, runRollbackSh, versionAt, type Box } from './safe-install-fixtures.js';

let b: Box;
afterEach(() => { fs.rmSync(b.home, { recursive: true, force: true }); });

it('refuses, and says beforehand there is no copy, when the build lacks the step the copy is at', () => {
  b = makeBox('rollback-twice-');
  const live = path.join(b.dojo, 'data', 'dojo.db');
  // The first roll back left 3.4.1 installed and used up its folder; 3.4.0 is what is left.
  makeTreeWithSteps(b.platform, '3.4.1', ['209_a.sql', '210_b.sql']);
  makeTreeWithSteps(path.join(b.dojo, 'platform.backup-3.4.0'), '3.4.0', ['209_a.sql']);
  levelDb(live, ['209_a.sql', '210_b.sql'], 'newer');
  const dataBackup = levelDb(path.join(b.dojo, 'data', 'backups', 'dojo-pre-1-of-2-2026-11-16T10-00-00.db'), ['209_a.sql', '210_b.sql'], 'before');
  fs.writeFileSync(path.join(b.dojo, 'update-state.json'), JSON.stringify({
    phase: 'booting-restore', targetVersion: '3.5.0', backupDir: path.join(b.dojo, 'platform.backup-3.4.1'), dataBackup,
  }, null, 2));

  expect(runRollbackSh(b, ['--print-target']).out.trim().split('\n')[1]).toBe('data none');
  const r = runRollbackSh(b);
  expect(r.code, r.out).toBe(1);
  expect(versionAt(b.platform)).toBe('3.4.1');
  expect(whichDb(live)).toBe('newer');
});
