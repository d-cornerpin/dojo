// The boot sentinel settles a swap whose live tree is an EARLIER version as booting-restore, so a failed
// start of the owner's chosen restore is never taken for a failed forward update and rolled forward again.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { markPendingUpdate, readMarker, UPDATE_STATE_PATH } from '../../update-state.js';
import { settlePendingInstall } from '../install-tree.js';

let box = '';
afterEach(() => {
  if (box) fs.rmSync(box, { recursive: true, force: true });
  box = '';
  fs.rmSync(UPDATE_STATE_PATH, { force: true });
});

// A marker whose swap did land (live tree at the target) with its staging folder gone, as when the
// installer dies before its mark. Returns the dojo dir the next boot passes to the sentinel.
function cutOffSwap(target: string, previous: string): string {
  box = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'settle-'));
  const dojoDir = path.join(box, '.dojo');
  const platform = path.join(dojoDir, 'platform');
  fs.mkdirSync(platform, { recursive: true });
  fs.writeFileSync(path.join(platform, 'package.json'), JSON.stringify({ version: target }));
  markPendingUpdate({
    targetVersion: target, previousVersion: previous, backupDir: '/b',
    stagingDir: path.join(dojoDir, 'platform.staging-1-1'), // never created: the folder is gone
  });
  return dojoDir;
}

describe('a restore cut off before its mark still boots as a restore', () => {
  it('settles a swap to an earlier version as booting-restore', () => {
    const dojoDir = cutOffSwap('4.0.0', '4.1.0');
    expect(settlePendingInstall(dojoDir)).toBe('booting-restore');
    expect(readMarker()?.phase).toBe('booting-restore');
  });

  it('still settles a swap to a newer version as booting-new', () => {
    const dojoDir = cutOffSwap('4.1.0', '4.0.0');
    expect(settlePendingInstall(dojoDir)).toBe('booting-new');
    expect(readMarker()?.phase).toBe('booting-new');
  });
});
