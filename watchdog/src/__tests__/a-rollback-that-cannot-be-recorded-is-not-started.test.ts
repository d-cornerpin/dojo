// The watchdog spends its one rollback only when it could write down that it did; otherwise every later
// check would start another.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claimRollbackDecision, writeMarker, type UpdateMarker } from '../auto-rollback.js';

const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'rollback-record-'));
const record = path.join(dir, 'update-state.json');
afterEach(() => { fs.chmodSync(dir, 0o755); });

const failing = {
  phase: 'booting-new', bootAttempts: 3, rollbackCount: 0, writeSeq: 4, firstBootAt: new Date().toISOString(),
  confirmedHealthyAt: null, updatedAt: new Date().toISOString(),
} as UpdateMarker;

describe('a rollback that cannot be recorded is not started', () => {
  it('decides nothing while the record cannot be written, and rolls back once it can', () => {
    writeMarker(failing, record);
    fs.chmodSync(dir, 0o500);
    expect(claimRollbackDecision(Date.now(), record).decision).toEqual({ action: 'none' });
    fs.chmodSync(dir, 0o755);
    expect(claimRollbackDecision(Date.now(), record).decision).toEqual({ action: 'rollback' });
  }, 30_000);
});
