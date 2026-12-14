// A restore the owner chose by hand is not a self-update episode: a failed start of it is an ordinary
// outage, so the watchdog reads the phase and never rolls it forward to the newer build.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decideAutoRollback, readMarker, type UpdateMarker } from '../../../../../watchdog/src/auto-rollback.js';

const CHOSEN = Date.parse('2026-11-16T12:00:00.000Z');
const MIN = 60_000;

describe('a failed restore is not rolled forward', () => {
  it('reads booting-restore from the file and leaves the failing restore alone; the same marker as booting-new rolls back', () => {
    const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'wd-restore-'));
    const file = path.join(dir, 'update-state.json');
    const restore: UpdateMarker = {
      phase: 'booting-restore', targetVersion: '3.4.1', previousVersion: '3.5.0', backupDir: '/b', stagingDir: null,
      bootAttempts: 3, firstBootAt: new Date(CHOSEN - 20 * MIN).toISOString(), lastBootAt: null,
      confirmedHealthyAt: null, rollbackCount: 0, migrationsRanDuringEpisode: false, dataBackup: null,
      failedReason: null, writeSeq: 1, updatedAt: new Date(CHOSEN - 20 * MIN).toISOString(),
    };
    fs.writeFileSync(file, JSON.stringify(restore));
    const fromFile = readMarker(file);
    expect(fromFile?.phase).toBe('booting-restore');
    expect(decideAutoRollback(fromFile, CHOSEN)).toEqual({ action: 'none' });
    expect(fromFile && decideAutoRollback({ ...fromFile, phase: 'booting-new' }, CHOSEN)).toEqual({ action: 'rollback' });
  });
});
