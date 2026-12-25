// One installer, one door: the update route, rollback.sh and deploy/install.sh all hand their tree to
// the same swap, so a box ends a failed update wholly old or wholly new, never half-copied.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO_ROOT, makeBox, makeTree, runRollbackSh, versionAt, type Box } from './safe-install-fixtures.js';

describe('the watchdog repairs a missing platform folder and tells the owner', () => {
  it('decides what it will say from the facts on disk', async () => {
    const box = makeBox('t197-wd-');
    try {
      const { decideSwapHeal } = await import('../../../../../watchdog/src/swap-heal.js');
      makeTree(box.platform, '3.3.3');
      expect(decideSwapHeal(box.dojo, null).action).toBe('none');
      // CONTROL: no packaged install (no launchd platform job): a missing folder is not news.
      fs.renameSync(box.platform, path.join(box.dojo, 'platform.backup-3.3.3'));
      expect(decideSwapHeal(box.dojo, null).action, 'a source-checkout box is never told its program is missing').toBe('none');
      fs.renameSync(path.join(box.dojo, 'platform.backup-3.3.3'), box.platform);
      fs.writeFileSync(path.join(box.home, 'Library', 'LaunchAgents', 'com.dojo.platform.plist'), '<plist/>');

      fs.renameSync(box.platform, path.join(box.dojo, 'platform.backup-3.3.3'));
      const staged = makeTree(path.join(box.dojo, 'platform.staging-1-1', 'platform'), '3.4.0');
      const pending = { phase: 'pending-update', targetVersion: '3.4.0', previousVersion: '3.3.3',
        backupDir: path.join(box.dojo, 'platform.backup-3.3.3'), stagingDir: staged } as never;
      const fwd = decideSwapHeal(box.dojo, pending);
      expect(fwd).toMatchObject({ action: 'heal', finishes: 'update' });
      expect((fwd as { text: string }).text).toMatch(/3\.4\.0/);
      expect((fwd as { text: string }).text).toMatch(/data was not touched/i);

      fs.rmSync(staged, { recursive: true });
      const back = decideSwapHeal(box.dojo, pending);
      expect(back).toMatchObject({ action: 'heal', finishes: 'restore' });
      expect((back as { text: string }).text).toMatch(/3\.3\.3/);

      // A half-deleted copy is one rollback.sh passes over, so it is not promised either.
      fs.rmSync(path.join(box.dojo, 'platform.backup-3.3.3', 'packages'), { recursive: true });
      const none = decideSwapHeal(box.dojo, pending);
      expect(none).toMatchObject({ action: 'heal', finishes: 'nothing-to-restore' });
      expect((none as { text: string }).text).toMatch(/installer/i);
    } finally { fs.rmSync(box.home, { recursive: true, force: true }); }
  });

  it('waits while a LIVE installer holds the swap lock, and repairs once its holder is dead', async () => {
    const box = makeBox('t197-wd-lock-');
    try {
      const { decideSwapHeal } = await import('../../../../../watchdog/src/swap-heal.js');
      fs.writeFileSync(path.join(box.home, 'Library', 'LaunchAgents', 'com.dojo.platform.plist'), '<plist/>');
      makeTree(path.join(box.dojo, 'platform.backup-3.3.3'), '3.3.3');
      const lock = path.join(box.dojo, 'rollback.lock');
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
      expect(decideSwapHeal(box.dojo, null).action).toBe('wait');
      fs.writeFileSync(path.join(lock, 'pid'), '999999');
      expect(decideSwapHeal(box.dojo, null).action).toBe('heal');
    } finally { fs.rmSync(box.home, { recursive: true, force: true }); }
  });
});

describe('rollback.sh: the swap lock knows when its holder is dead', () => {
  let box: Box;
  afterEach(() => { fs.rmSync(box.home, { recursive: true, force: true }); });

  it('a lock left by a killed process does not block recovery for ever', () => {
    box = makeBox('t197-lock-');
    makeTree(box.platform, '3.4.0');
    makeTree(path.join(box.dojo, 'platform.backup-3.3.3'), '3.3.3');
    fs.mkdirSync(path.join(box.dojo, 'rollback.lock'));
    fs.writeFileSync(path.join(box.dojo, 'rollback.lock', 'pid'), '999999');
    const r = runRollbackSh(box);
    expect(r.code, r.out).toBe(0);
    expect(versionAt(box.platform)).toBe('3.3.3');
    expect(fs.existsSync(path.join(box.dojo, 'rollback.lock')), 'released on exit').toBe(false);
  });

  it('a lock held by a LIVE process is respected', () => {
    box = makeBox('t197-lock-live-');
    makeTree(box.platform, '3.4.0');
    makeTree(path.join(box.dojo, 'platform.backup-3.3.3'), '3.3.3');
    fs.mkdirSync(path.join(box.dojo, 'rollback.lock'));
    fs.writeFileSync(path.join(box.dojo, 'rollback.lock', 'pid'), String(process.pid));
    const r = runRollbackSh(box);
    expect(r.code).not.toBe(0);
    expect(versionAt(box.platform)).toBe('3.4.0');
    expect(fs.existsSync(path.join(box.dojo, 'rollback.lock')), 'not ours to remove').toBe(true);
  });

  it('--heal on a box whose platform is in place does nothing', () => {
    box = makeBox('t197-heal-noop-');
    makeTree(box.platform, '3.4.0');
    makeTree(path.join(box.dojo, 'platform.backup-3.3.3'), '3.3.3');
    expect(runRollbackSh(box, ['--heal']).code).toBe(0);
    expect(versionAt(box.platform)).toBe('3.4.0');
    expect(fs.existsSync(path.join(box.home, 'launchctl.log')), 'launchd untouched').toBe(false);
  });

  it('--heal finishes an interrupted rollback.sh (cut off between ITS two moves)', () => {
    box = makeBox('t197-heal-rb-');
    // rollback.sh moved the failed build aside and died before moving the backup in.
    makeTree(path.join(box.dojo, 'platform.failed-3.4.0-20261017-120000'), '3.4.0');
    const bk = makeTree(path.join(box.dojo, 'platform.backup-3.3.3'), '3.3.3');
    fs.writeFileSync(path.join(box.dojo, 'update-state.json'),
      JSON.stringify({ phase: 'rolled-back', backupDir: bk, targetVersion: '3.4.0', previousVersion: '3.3.3' }));
    const r = runRollbackSh(box, ['--heal']);
    expect(r.code, r.out).toBe(0);
    expect(versionAt(box.platform)).toBe('3.3.3');
  });
});

describe('the bundled watchdog refresh swaps its code whole, and heals the gap', () => {
  it('a missing dist with a complete next copy beside it is put back', async () => {
    const box = makeBox('t197-wdr-');
    try {
      const { healWatchdogDistSwap } = await import('../../services/watchdog-refresh.js');
      const installed = path.join(box.dojo, 'watchdog');
      fs.mkdirSync(path.join(installed, 'dist.next'), { recursive: true });
      fs.writeFileSync(path.join(installed, 'dist.next', 'index.js'), '// next');
      expect(healWatchdogDistSwap(installed)).toBe('restored-next');
      expect(fs.readFileSync(path.join(installed, 'dist', 'index.js'), 'utf8')).toBe('// next');
      expect(healWatchdogDistSwap(installed)).toBe('none');
    } finally { fs.rmSync(box.home, { recursive: true, force: true }); }
  });
});

describe('install.sh goes through the same installer', () => {
  const CLI = path.join(REPO_ROOT, 'packages/server/src/update/install-tree-cli.ts');
  const LOADER = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'esm', 'index.mjs');
  // The CLI's own files, out in the open with nothing above them but a scratch folder: an unpacked
  // release runs this same graph while it still has no node_modules.
  const CLI_GRAPH = ['home.ts', 'logger.ts', 'log-rotation.ts', 'update-state.ts', 'child-idle-bound.ts',
    'db/migration-backup.ts', 'update/install-tree-cli.ts', 'update/install-tree.ts', 'update/copy-tree.ts',
    'update/disk-preflight.ts', 'update/child-failure.ts', 'update/version-order.ts'];
  const runCli = (box: Box, src: string, script = CLI): { code: number; out: string } => {
    try {
      const out = execFileSync(process.execPath, ['--import', LOADER, script, src], {
        env: { ...process.env, DOJO_HOME: box.home, HOME: box.home, PATH: `${box.bin}:${process.env.PATH ?? ''}`, NPM_MODE: 'ok' },
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out };
    } catch (err) {
      const e = err as { status?: number; stdout?: string; stderr?: string };
      return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  };

  it('a fresh box: the platform appears whole, and no update episode is invented', () => {
    const box = makeBox('t197-cli-fresh-');
    try {
      const src = makeTree(path.join(box.home, 'pkg', 'platform'), '3.4.0', { native: true });
      const r = runCli(box, src);
      expect(r.code, r.out).toBe(0);
      expect(versionAt(box.platform)).toBe('3.4.0');
      expect(fs.existsSync(path.join(box.dojo, 'update-state.json'))).toBe(false);
      expect(fs.readdirSync(box.dojo).filter((n) => n.startsWith('platform.staging-')), 'no work left behind').toEqual([]);
    } finally { fs.rmSync(box.home, { recursive: true, force: true }); }
  }, 60_000);

  it('a reinstall over a working box keeps the old tree as the backup and opens a supervised episode', () => {
    const box = makeBox('t197-cli-re-');
    try {
      makeTree(box.platform, '3.3.3', { native: true });
      const src = makeTree(path.join(box.home, 'pkg', 'platform'), '3.4.0');
      const r = runCli(box, src);
      expect(r.code, r.out).toBe(0);
      expect(versionAt(box.platform)).toBe('3.4.0');
      expect(versionAt(path.join(box.dojo, 'platform.backup-3.3.3'))).toBe('3.3.3');
      expect(fs.existsSync(path.join(box.platform, 'node_modules', 'better-sqlite3')), 'dependencies carried').toBe(true);
      const m = JSON.parse(fs.readFileSync(path.join(box.dojo, 'update-state.json'), 'utf8'));
      // install.sh restarts the services next; that boot settles this to booting-new.
      expect(m.phase).toBe('pending-update');
      expect(m.backupDir).toBe(path.join(box.dojo, 'platform.backup-3.3.3'));
    } finally { fs.rmSync(box.home, { recursive: true, force: true }); }
  }, 60_000);

  it('a work folder that cannot be removed does not turn a finished install into a failed one', () => {
    const box = makeBox('t197-cli-stuck-');
    try {
      const src = makeTree(path.join(box.home, 'pkg', 'platform'), '3.4.0', { native: true });
      fs.writeFileSync(path.join(box.bin, 'npm'), '#!/bin/sh\nmkdir ../stuck && touch ../stuck/file && chmod 500 ../stuck\n', { mode: 0o755 });
      const r = runCli(box, src);
      expect(r.code, r.out).toBe(0);
      expect(versionAt(box.platform)).toBe('3.4.0');
    } finally { execFileSync('chmod', ['-R', 'u+w', box.dojo]); fs.rmSync(box.home, { recursive: true, force: true }); }
  }, 60_000);

  it('the CLI runs where no node_modules exists above it: its graph needs no package', () => {
    const box = makeBox('t197-cli-no-deps-');
    try {
      const copies = path.join(box.home, 'copies');
      // The copy reads as ES modules the way an unpacked package does, and holds no node_modules.
      fs.mkdirSync(copies, { recursive: true });
      fs.writeFileSync(path.join(copies, 'package.json'), JSON.stringify({ type: 'module' }));
      for (const f of CLI_GRAPH) {
        const dest = path.join(copies, f);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(REPO_ROOT, 'packages', 'server', 'src', f), dest);
      }
      const src = makeTree(path.join(box.home, 'pkg', 'platform'), '3.4.0', { native: true });
      const r = runCli(box, src, path.join(copies, 'update', 'install-tree-cli.ts'));
      expect(r.code, r.out).toBe(0);
      expect(versionAt(box.platform)).toBe('3.4.0');
    } finally { fs.rmSync(box.home, { recursive: true, force: true }); }
  }, 60_000);
});

describe('the interrupted-update notice is claimed exactly once', () => {
  it('two claims on the same record: one wins, and the record goes quiet', async () => {
    const box = makeBox('t197-claim-');
    try {
      const { claimInterruptedNotice } = await import('../../../../../watchdog/src/swap-heal.js');
      const statePath = path.join(box.dojo, 'update-state.json');
      const m = { phase: 'interrupted', targetVersion: '3.4.0', previousVersion: '3.3.3', writeSeq: 7 } as never;
      fs.writeFileSync(statePath, JSON.stringify(m));
      expect(claimInterruptedNotice(m, statePath)).toBe(true);
      expect(claimInterruptedNotice(m, statePath)).toBe(false);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).phase).toBe('idle');
    } finally { fs.rmSync(box.home, { recursive: true, force: true }); }
  });
});
