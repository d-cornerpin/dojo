// A hand restore of an earlier version marks its own update phase, so a build that then fails to start is never
// taken for a failed forward update and rolled back onto the newer version the owner left on purpose.
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';

import { markPendingUpdate, markBootingNew, confirmHealthy, readMarker, UPDATE_STATE_PATH } from '../../update-state.js';

beforeEach(() => {
  fs.rmSync(UPDATE_STATE_PATH, { force: true });
  markPendingUpdate({ targetVersion: '3.5.0', previousVersion: '3.4.1', backupDir: '/b', stagingDir: '/s' });
});

describe('a restore has its own update phase', () => {
  it('markBootingNew("booting-restore") records a restore, not a forward update', () => {
    markBootingNew('booting-restore');
    expect(readMarker()?.phase).toBe('booting-restore');
  });

  it('a restore boot confirms healthy and closes the episode', () => {
    markBootingNew('booting-restore');
    expect(confirmHealthy()).toBe(true);
    const m = readMarker();
    expect(m?.phase).toBe('healthy');
    expect(m?.confirmedHealthyAt).toBeTruthy();
  });

  it('markBootingNew with no argument still marks a forward update', () => {
    markBootingNew();
    expect(readMarker()?.phase).toBe('booting-new');
  });
});
