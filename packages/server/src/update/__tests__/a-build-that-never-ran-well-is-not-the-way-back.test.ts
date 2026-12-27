// A build that was never confirmed healthy is not a previous version: installing over it keeps the way back
// (the program and the data copy) its own update recorded. Real installer, real folders, real rollback.sh.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { levelDb, makeBox, makeTreeWithSteps, readJson, runRollbackSh, versionAt, whichDb, type Box } from './safe-install-fixtures.js';
import type { InstallStep, InstallTreeResult } from '../install-tree.js';

const OLD_STEPS = ['209_a.sql'];
const NEW_STEPS = ['209_a.sql', '900_b.sql'];
let b: Box;
let live: string;
let copy: string;

beforeEach(() => {
  b = makeBox('never-ran-well-');
  vi.stubEnv('DOJO_HOME', b.home); // read when the two modules load, so each box loads them anew
  vi.resetModules();
  live = path.join(b.dojo, 'data', 'dojo.db');
  copy = path.join(b.dojo, 'data', 'backups', 'dojo-pre-1-of-2-2026-12-26T10-00-00.db');
  makeTreeWithSteps(b.platform, '3.5.3', OLD_STEPS, { native: 'real' });
  levelDb(live, OLD_STEPS, 'before');
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(b.home, { recursive: true, force: true });
});

async function install(version: string, steps = NEW_STEPS, onStep?: (step: InstallStep, staged: string) => void): Promise<InstallTreeResult> {
  const { installPlatformTree, newInstallWorkDir } = await import('../install-tree.js');
  const staged = makeTreeWithSteps(path.join(newInstallWorkDir(b.dojo), 'platform'), version, steps);
  return installPlatformTree({
    dojoDir: b.dojo, stagedDir: staged, targetVersion: version, previousVersion: null,
    runInstall: async () => undefined, onStep: (step) => onStep?.(step, staged),
  });
}
/** What the next start does first (index.ts). */
async function boot(): Promise<typeof import('../../update-state.js')> {
  (await import('../install-tree.js')).settlePendingInstall(b.dojo);
  const state = await import('../../update-state.js');
  state.recordBootAttempt();
  return state;
}
/** The new build's first start: it copies the data, changes it, and never gets well. */
async function firstStartFails(): Promise<void> {
  levelDb(copy, OLD_STEPS, 'before');
  fs.rmSync(live, { force: true });
  levelDb(live, NEW_STEPS, 'newer');
  (await boot()).markMigrationsRan(copy);
}
const marker = (): Record<string, unknown> => readJson(path.join(b.dojo, 'update-state.json'))!;
const kept = (version: string): string => path.join(b.dojo, `platform.backup-${version}`);
const failed = (): string[] => fs.readdirSync(b.dojo).filter((n) => /^platform\.failed-.+-\d{8}-\d{6}$/.test(n));

describe('installing over a build that never ran well keeps the way back', () => {
  it('installed twice without a start: the way back is still the version before', async () => {
    await install('4.0.0');
    expect(await install('4.0.0')).toEqual({ ok: true, backupDir: kept('3.5.3') });
    expect(marker()).toMatchObject({ phase: 'pending-update', previousVersion: '3.5.3', backupDir: kept('3.5.3') });
    expect(failed()).toHaveLength(1);
    expect(runRollbackSh(b).code).toBe(0);
    expect(versionAt(b.platform)).toBe('3.5.3');
  });

  it('started once, then installed again: the rollback brings the old program and the old data', async () => {
    await install('4.0.0');
    await firstStartFails();
    await install('4.0.0');
    const r = runRollbackSh(b);
    expect(r.code, r.out).toBe(0);
    expect(versionAt(b.platform)).toBe('3.5.3');
    expect(whichDb(live)).toBe('before');
  });

  it('a broken build followed by a newer broken build goes back past both', async () => {
    await install('4.0.0-preflight.1');
    await firstStartFails();
    await install('4.0.0-preflight.2');
    expect(marker()).toMatchObject({ targetVersion: '4.0.0-preflight.2', previousVersion: '3.5.3', backupDir: kept('3.5.3'), dataBackup: copy });
  });

  it('a swap that fails puts the build that was there back in place', async () => {
    await install('4.0.0');
    // The staged tree vanishes after it was recorded, so the second rename fails.
    await install('4.0.0', NEW_STEPS, (step, staged) => { if (step === 'aside') fs.rmSync(staged, { recursive: true }); });
    expect(versionAt(b.platform)).toBe('4.0.0');
    expect(failed()).toEqual([]);
    expect(marker()).toMatchObject({ previousVersion: '3.5.3', backupDir: kept('3.5.3') });
  });
});

describe('a build that ran well is the previous version', () => {
  it('a healthy build installed again names itself, not the version before it', async () => {
    await install('4.0.0');
    (await boot()).confirmHealthy();
    await install('4.0.0');
    expect(marker()).toMatchObject({ previousVersion: '4.0.0', backupDir: kept('4.0.0'), dataBackup: null });
    expect(versionAt(kept('4.0.0'))).toBe('4.0.0');
  });

  it('a build given up on that ran well after all counts as well', async () => {
    await install('4.0.0');
    fs.writeFileSync(path.join(b.dojo, 'update-state.json'), JSON.stringify({ ...marker(), phase: 'failed-permanently' }));
    (await boot()).confirmHealthy();
    expect(marker().phase, 'the record of the failure stays').toBe('failed-permanently');
    await install('4.0.1');
    expect(marker()).toMatchObject({ previousVersion: '4.0.0', backupDir: kept('4.0.0') });
  });

  it('going back by hand from an unproven build is a restore, never an update to undo', async () => {
    await install('4.0.0', OLD_STEPS);
    await boot();
    await install('3.5.3', OLD_STEPS);
    expect((await boot()).readMarker()).toMatchObject({ phase: 'booting-restore', previousVersion: '4.0.0' });
  });
});
