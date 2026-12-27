// The one way a platform tree becomes live: the new tree is built and checked beside the live one,
// then switched in by two renames (live -> platform.backup-<old>, or platform.failed-<old>-<time> for an
// update that never ran well; staged -> live), so the box is wholly old or wholly new. The swap is
// recorded first (`markPendingUpdate`) so `rollback.sh --heal` (run by the watchdog when the folder is
// missing) and the boot sentinel (`settlePendingInstall`) can finish it. The old tree is the backup: no
// `cp -R`. Callers: the in-app update, the rollback route and `deploy/install.sh`
// (via `install-tree-cli.ts`, run from the unpacked release, so Node built-ins only).
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createLogger } from '../logger.js';
import { markPendingUpdate, readMarker, updateMarker, wayBackOfUnprovenUpdate, type UpdatePhase } from '../update-state.js';
import { attachIdleBound } from '../child-idle-bound.js';
import { cloneTree } from './copy-tree.js';
import { isOutOfSpaceError, outOfSpaceFailureMessage } from './disk-preflight.js';
import { childFailureText } from './child-failure.js';
import { compareVersions, TAKE_35_FIRST } from './version-order.js';

const execFileAsync = promisify(execFile);
const logger = createLogger('install-tree');

/** Work dirs are `platform.staging-<installer pid>-<ms>`: a dead pid means an orphan. */
export const STAGING_PREFIX = 'platform.staging-';
/** THE lock for anything that moves `~/.dojo/platform` (rollback.sh's, by name); holds a pid. */
export const SWAP_LOCK = 'rollback.lock';

export type InstallStep = 'deps-cloned' | 'deps-installed' | 'verified' | 'marked' | 'aside' | 'swapped';

/** The oldest live version an update goes straight from: 4.0 dropped the repairs for older boxes,
 *  which must take the latest 3.5 release first. Not the marker question (`FIRST_MARKED_VERSION`). */
const OLDEST_STRAIGHT_UPDATE_FROM = '3.1.17';

/** npm is bounded by SILENCE, not a flat total, so a slow but moving install finishes. */
const INSTALL_IDLE_MS = 120_000;
export const INSTALL_CEILING_MS = 30 * 60_000;
const DEFAULT_ENV = (): NodeJS.ProcessEnv => ({ ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ''}` });

export async function runNpmInstall(cwd: string, env: NodeJS.ProcessEnv = DEFAULT_ENV()): Promise<void> {
  const child = spawn('/bin/sh', ['-c', 'npm install --omit=dev'], { cwd, env });
  await attachIdleBound(child, { idleMs: INSTALL_IDLE_MS, ceilingMs: INSTALL_CEILING_MS });
}

export function newInstallWorkDir(dojoDir: string): string {
  const dir = path.join(dojoDir, `${STAGING_PREFIX}${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** install.sh's staging: a COPY (the package sits on another volume; the swap needs this one). */
export function stagePackageCopy(source: string, dojoDir: string): { work: string; staged: string } {
  const work = newInstallWorkDir(dojoDir);
  fs.cpSync(source, path.join(work, 'platform'), { recursive: true, verbatimSymlinks: true });
  return { work, staged: path.join(work, 'platform') };
}

/** Never throws: a folder that will not go says nothing about the install, and `leftovers.ts` takes it at a later start. */
export function discardWorkDir(work: string): void {
  try { fs.rmSync(work, { recursive: true, force: true }); }
  catch (err) { logger.warn('The install work folder could not be removed; a later start removes it', { work, error: (err as Error).message }); }
}

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Work dirs whose installer process is gone. Never one a running installer still owns. */
export function deadInstallWorkDirs(dojoDir: string): string[] {
  let names: string[] = [];
  try { names = fs.readdirSync(dojoDir); } catch { return []; }
  return names.filter((n) => {
    if (!n.startsWith(STAGING_PREFIX)) return false;
    const pid = Number(n.slice(STAGING_PREFIX.length).split('-')[0]);
    return !Number.isInteger(pid) || pid <= 0 || !pidAlive(pid);
  }).map((n) => path.join(dojoDir, n));
}

/** The swap lock, or the reason it is busy. A dead holder is no holder; another user's (EPERM) is alive.
 *  Takeover is atomic as in rollback.sh: only the winner of `mkdir <lock>.takeover` deletes a stale lock. */
export function acquireSwapLock(dojoDir: string): (() => void) | { busy: string } {
  const lock = path.join(dojoDir, SWAP_LOCK);
  const pidFile = path.join(lock, 'pid');
  const takeover = `${lock}.takeover`;
  const take = (): (() => void) => {
    fs.writeFileSync(pidFile, String(process.pid));
    return () => {
      try { if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.rmSync(lock, { recursive: true, force: true }); } catch { /* gone */ }
    };
  };
  // null: free or stale (take over). Otherwise the reason it is busy.
  const busyReason = (): string | null => {
    let holder: number | null = null;
    try { holder = Number(fs.readFileSync(pidFile, 'utf8').trim()) || null; } catch { /* no pid yet */ }
    if (holder !== null && pidAlive(holder)) return `another install or restore is already running (process ${holder})`;
    // No pid yet: the holder writes it right after mkdir (or a script that predates the pid file).
    try { if (holder === null && Date.now() - fs.statSync(lock).mtimeMs < 60_000) return 'another install or restore is just starting'; } catch { /* gone */ }
    return null;
  };
  // A takeover marker a crashed run left behind goes after a minute.
  const clearOldMarker = (): boolean => {
    try {
      if (Date.now() - fs.statSync(takeover).mtimeMs < 60_000) return false;
      fs.renameSync(takeover, `${takeover}.dead.${process.pid}`);
      fs.rmSync(`${takeover}.dead.${process.pid}`, { recursive: true, force: true });
      return true;
    } catch { return false; }
  };
  // Two tries: the run that clears an old marker goes on to take over itself.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(lock);
      const r = take();
      clearOldMarker();
      return r;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return { busy: `the install lock could not be taken (${(err as Error).message})` };
    }
    const reason = busyReason();
    if (reason !== null) return { busy: reason };
    try { fs.mkdirSync(takeover); } catch {
      if (clearOldMarker()) continue;
      return { busy: 'another install or restore is taking over the lock' };
    }
    try {
      const again = fs.existsSync(lock) ? busyReason() : null;
      if (again !== null) return { busy: again };
      fs.rmSync(lock, { recursive: true, force: true });
      try { fs.mkdirSync(lock); } catch { return { busy: 'the install lock could not be taken' }; }
      return take();
    } finally { try { fs.rmdirSync(takeover); } catch { /* already gone */ } }
  }
  return { busy: 'the install lock could not be taken' };
}

export function treeVersion(dir: string): string | null {
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && v !== '' ? v : null;
  } catch { return null; }
}

// Loads the database module from the STAGED tree in a separate node, with no flat give-up (a loaded
// Mac's cold load is slow, not broken): catches a missing or wrong-ABI binding. With it, read-only, it
// leaves with DATA_IS_AHEAD when the last step applied to the real data is not one of the staged tree's.
const DATA_IS_AHEAD = 3;
const DATABASE_SMOKE = "const r=require('module').createRequire(process.argv[1]+'/');const fs=require('fs');"
  + "const D=r('better-sqlite3');const d=new D(':memory:');d.prepare('select 1').get();d.close();"
  + "const steps=process.argv[1]+'/dist/db/migrations';if(fs.existsSync(process.argv[2])&&fs.existsSync(steps)){"
  + "const x=new D(process.argv[2],{readonly:true});if(x.prepare(\"select 1 from sqlite_master where name='_migrations'\").get()){"
  + "const last=x.prepare('select name from _migrations order by rowid desc limit 1').get()?.name;"
  + `if(last&&!fs.readdirSync(steps).includes(last))process.exit(${DATA_IS_AHEAD});}x.close();}`;

/** Why the staged tree must not go live, or null when it may. */
export async function verifyStagedTree(dir: string, targetVersion: string, dbFile: string): Promise<string | null> {
  const v = treeVersion(dir);
  if (v !== targetVersion) return `it says it is version ${v ?? 'unknown'}, not ${targetVersion}`;
  if (!fs.existsSync(path.join(dir, 'packages', 'server', 'dist', 'index.js'))) return 'its server program is missing';
  try {
    await execFileAsync(process.execPath, ['-e', DATABASE_SMOKE, path.join(dir, 'packages', 'server'), dbFile]);
  } catch (err) {
    const { code, stderr, message } = err as { code?: number; stderr?: string; message: string };
    // A program without the data's last change would refuse to start on it.
    if (code === DATA_IS_AHEAD) {
      return `it cannot read your data: the last change made to it is one ${targetVersion} does not have. `
        + 'Choose Roll Back in the menu bar, which puts your data from before the update back too';
    }
    const why = stderr?.split('\n').find((line) => /Error\b/.test(line)) ?? message;
    return `its database module could not be loaded, or could not read your data (${why})`;
  }
  return null;
}

/**
 * Settle a 'pending-update' its installer did not live to finish: the live tree is wholly one side, so
 * the marker becomes booting-new (staged tree consumed), booting-restore when the swap went to an older
 * version, or interrupted. Staging-installer markers only: an in-place updater's tree may be mixed.
 * Called at boot and when the installer's own swap fails.
 */
export function settlePendingInstall(dojoDir: string): UpdatePhase | null {
  const live = treeVersion(path.join(dojoDir, 'platform'));
  let settled: UpdatePhase | null = null;
  updateMarker((m) => {
    if (!m || m.phase !== 'pending-update' || !m.stagingDir) return null;
    const older = !!m.previousVersion && !!m.targetVersion && compareVersions(m.targetVersion, m.previousVersion) < 0;
    settled = live === m.targetVersion && !fs.existsSync(m.stagingDir) ? (older ? 'booting-restore' : 'booting-new') : 'interrupted';
    return { ...m, phase: settled, bootAttempts: 0, firstBootAt: null, lastBootAt: null, confirmedHealthyAt: null };
  });
  return settled;
}

export interface InstallTreeArgs {
  /** `~/.dojo`. The staged tree must be on this volume: the swap is a rename. */
  dojoDir: string;
  /** A complete platform tree; its node_modules may be absent (cloned from live here). */
  stagedDir: string;
  targetVersion: string;
  /** The version being replaced, for the record. Read from the live tree when null. */
  previousVersion: string | null;
  runInstall: (cwd: string) => Promise<unknown>;
  /** Runs when the new tree is ready and checked, with nothing locked: the in-app update waits here for a quiet moment. */
  beforeSwap?: () => Promise<void>;
  /** Progress, and the seam the fault-injection suite kills the process at. */
  onStep?: (step: InstallStep) => void;
}

export type InstallTreeResult = { ok: true; backupDir: string | null } | { ok: false; message: string };

export async function installPlatformTree(a: InstallTreeArgs): Promise<InstallTreeResult> {
  const platformDir = path.join(a.dojoDir, 'platform');
  const live = treeVersion(platformDir);
  const kept = `Nothing was changed: Dojo is still running ${live ?? 'the version it had'}.`;
  const step = (s: InstallStep): void => { logger.info('install step', { step: s, target: a.targetVersion }); a.onStep?.(s); };
  const fail = (message: string): InstallTreeResult => {
    discardWorkDir(a.stagedDir);
    logger.warn('install refused before the swap; the live tree is untouched', { message });
    return { ok: false, message };
  };

  // Guards the 4.0 installer and updates run by a box already on 4.0: a box older than 3.1.17 (or one whose
  // version cannot be read) must update to the latest 3.5 first. An older box's own updater never reaches it (db/migrations.ts
  // asks the data at the start); a first install is never refused.
  if (fs.existsSync(platformDir) && (live === null || compareVersions(live, OLDEST_STRAIGHT_UPDATE_FROM) < 0)) {
    return fail(`This Dojo (${live ?? 'its version could not be read'}) is too old to update straight to ${a.targetVersion}. ${TAKE_35_FIRST} ${kept}`);
  }

  // ── 1. PREPARE, beside the live tree. Nothing here touches it, so nothing is locked. ──
  try {
    const liveModules = path.join(platformDir, 'node_modules');
    const stagedModules = path.join(a.stagedDir, 'node_modules');
    if (fs.existsSync(liveModules) && !fs.existsSync(stagedModules)) await cloneTree(liveModules, stagedModules);
    step('deps-cloned');
    await a.runInstall(a.stagedDir);
    step('deps-installed');
  } catch (err) {
    const why = childFailureText(err).slice(0, 300);
    if (isOutOfSpaceError(err)) return fail(`${outOfSpaceFailureMessage(why)} ${kept}`);
    return fail(`The update could not finish preparing ${a.targetVersion}: its add-ons did not install (${why}). ${kept} Check the internet connection and run the update again.`);
  }
  const bad = await verifyStagedTree(a.stagedDir, a.targetVersion, path.join(a.dojoDir, 'data', 'dojo.db'));
  if (bad) return fail(`The downloaded ${a.targetVersion} did not pass its safety check (${bad}), so it was not installed. ${kept}`);
  step('verified');
  await a.beforeSwap?.();

  // ── 2. SWAP, under the lock. Recorded first, so a crash between the renames can be finished. ──
  const release = acquireSwapLock(a.dojoDir);
  if (typeof release !== 'function') return fail(`The update could not start: ${release.busy}. ${kept}`);
  let marked = false;
  let aside: string | null = null; // where the live tree goes; null when there is none
  try {
    const now = treeVersion(platformDir);
    if (now !== live) return fail(`The update to ${a.targetVersion} was not installed: Dojo was changed to ${now ?? 'another version'} while it was being prepared. Run the update again.`);
    let backupDir: string | null = null;
    if (live) {
      // An unproven update is set aside as a failed build, under rollback.sh's name for one, and its way back is kept.
      // Going to an older version is a restore, which comes back to the build it left.
      const unproven = compareVersions(a.targetVersion, live) >= 0 ? wayBackOfUnprovenUpdate(live) : null;
      const stamp = new Date().toISOString().replace(/\D/g, '').replace(/^(\d{8})(\d{6}).*/, '$1-$2');
      aside = path.join(a.dojoDir, unproven ? `platform.failed-${live}-${stamp}` : `platform.backup-${live}`);
      if (fs.existsSync(aside)) await execFileAsync('rm', ['-rf', aside]);
      const wayBack = unproven ?? { previousVersion: a.previousVersion ?? live, backupDir: aside };
      backupDir = wayBack.backupDir;
      markPendingUpdate({ targetVersion: a.targetVersion, stagingDir: a.stagedDir, ...wayBack });
      const written = readMarker();
      if (written?.phase !== 'pending-update' || written.stagingDir !== a.stagedDir) {
        return fail(`The update could not be recorded (is the disk full?), so it was not installed. ${kept}`);
      }
      marked = true;
    }
    step('marked');
    if (aside) fs.renameSync(platformDir, aside);
    step('aside');
    try {
      fs.renameSync(a.stagedDir, platformDir);
    } catch (err) {
      // The watchdog's repair may have finished this very swap first; that is success.
      if (treeVersion(platformDir) !== a.targetVersion) throw err;
    }
    step('swapped');
    return { ok: true, backupDir };
  } catch (err) {
    // Only a rename can land here. Put the old tree back if the folder is missing, and let
    // the record say truthfully what is live.
    const platformMissing = !fs.existsSync(path.join(platformDir, 'package.json'));
    if (platformMissing && aside && fs.existsSync(aside)) {
      try { fs.rmSync(platformDir, { recursive: true, force: true }); fs.renameSync(aside, platformDir); } catch { /* the watchdog repairs it */ }
    }
    if (marked) settlePendingInstall(a.dojoDir);
    logger.error('install failed during the swap', { error: (err as Error).message });
    return fail(`The update to ${a.targetVersion} stopped while switching versions (${(err as Error).message}). `
      // States a fact, not an instruction.
      + `Dojo is now running ${treeVersion(platformDir) ?? 'no version'}. The watchdog puts the previous version back if this one does not start.`);
  } finally {
    release();
  }
}
