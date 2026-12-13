// A waiting update holds its install until `busyWith()` is empty, or the owner's "Update now" ends the wait.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { UpdateWait } from '../quiet-moment.js';
import { makeTree } from './safe-install-fixtures.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

// The real `applyUpdate` is driven with only the edges a unit run cannot own stood in for: the installer
// itself (a spy: the swap is not what this file is about), the checksum check, the watchdog refresh.
const { installPlatformTreeSpy } = vi.hoisted(() => ({ installPlatformTreeSpy: vi.fn() }));
vi.mock('../install-tree.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, installPlatformTree: installPlatformTreeSpy };
});
vi.mock('../artifact-integrity.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    fetchArtifactManifest: async () => 'x',
    verifyArtifactAgainstManifest: async () => ({ outcome: 'verified', digest: 'x' }),
  };
});
vi.mock('../../services/watchdog-refresh.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, refreshBundledWatchdog: async () => ({ refreshed: false, reason: 'test' }) };
});

const MAIN = 'agent-main';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'quiet-moment-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { activeRuns } = await import('../../agent/shared-state.js');
const { busyWith } = await import('../../agent/agent-status.js');
const { waitForQuietMoment, updateWaiting, updateNow, waitingWords } = await import('../quiet-moment.js');
const { applyUpdate, updateRouter } = await import('../../gateway/routes/update.js');
const { ARTIFACT_MANIFEST_ASSET } = await import('../artifact-integrity.js');
const { standingOwnerNotices } = await import('../../healer/owner-notice-kinds.js');
const { ownerToldOf, toldWords } = await import('../../healer/owner-notices.js');

beforeAll(() => {
  migrations.runMigrations();
  connection.getDb().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Main', 'idle')").run(MAIN);
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

beforeEach(() => {
  vi.useFakeTimers();
  activeRuns.clear();
  connection.getDb().prepare("UPDATE agents SET status = 'idle'").run();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('an update waits for a quiet moment', () => {
  it('resolves at once and never reports a wait when nothing is busy', async () => {
    const onWaiting = vi.fn();
    await waitForQuietMoment('9.9.9', onWaiting);
    expect(onWaiting).not.toHaveBeenCalled();
    expect(updateWaiting()).toBeNull();
  });

  it('holds while an agent runs, then resolves when it goes quiet', async () => {
    activeRuns.add(MAIN);
    const onWaiting = vi.fn();
    const waiting = waitForQuietMoment('9.9.9', onWaiting);
    let settled = false;
    void waiting.then(() => { settled = true; });
    await Promise.resolve();

    vi.advanceTimersByTime(10_000);
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(onWaiting).toHaveBeenCalledTimes(1);
    expect(onWaiting).toHaveBeenCalledWith(['Main']);
    expect(updateWaiting()).toEqual({ target: '9.9.9', since: expect.any(String), waitingFor: ['Main'] });

    activeRuns.delete(MAIN);
    vi.advanceTimersByTime(5_000);
    await waiting;
    expect(updateWaiting()).toBeNull();
  });

  it('resolves on "Update now" while the agent is still busy, and reports false when nothing waits', async () => {
    activeRuns.add(MAIN);
    const waiting = waitForQuietMoment('9.9.9', () => {});
    await Promise.resolve();
    expect(updateNow()).toBe(true);
    await waiting;
    expect(busyWith()).toEqual(['Main']);
    expect(updateWaiting()).toBeNull();
    expect(updateNow()).toBe(false);
  });

  it('names the busy agents in one sentence', () => {
    expect(waitingWords('9.9.9', ['Main', 'a reply being sent'])).toBe(
      '9.9.9 is downloaded and checked. It installs and Dojo restarts as soon as Main and a reply being sent finish what they are doing. "Update now" on the Update tab installs it at once.',
    );
  });
});

describe('a waiting update with nobody left to wait for', () => {
  it('says it installs now, with no gap and no "as soon as"', () => {
    const words = waitingWords('9.9.9', []);
    expect(words).toContain('9.9.9');
    expect(words).not.toContain('  ');
    expect(words).not.toContain('as soon as');
  });
});

describe('the update waits for a quiet moment before it installs', () => {
  const dojo = path.join(home, '.dojo');
  const platform = path.join(dojo, 'platform');
  const work = path.join(home, 'quiet-apply');
  const savedPath = process.env.PATH;

  function cleanDojo(): void {
    for (const n of fs.existsSync(dojo) ? fs.readdirSync(dojo) : []) {
      if (n === 'platform' || n.startsWith('platform.') || n.startsWith('update-state') || n === 'rollback.lock') {
        fs.rmSync(path.join(dojo, n), { recursive: true, force: true });
      }
    }
  }

  beforeAll(() => {
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.useRealTimers();
    cleanDojo();
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    makeTree(platform, '3.3.3', { native: true });
    // The release: a whole platform tree at the newer version, zipped as a real release would be.
    makeTree(path.join(work, 'zipsrc', 'dojo-platform', 'platform'), '3.4.0');
    execFileSync('zip', ['-qr', path.join(work, 'release.zip'), 'dojo-platform'], { cwd: path.join(work, 'zipsrc') });
    // A stand-in `curl`: copies the zip built above, and counts every download it makes.
    const bin = path.join(work, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'curl'),
      `#!/bin/sh\necho run >> "${path.join(work, 'curl-count')}"\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then cp "${path.join(work, 'release.zip')}" "$2"; shift; fi; shift; done\n`,
      { mode: 0o755 });
    process.env.PATH = `${bin}:${savedPath ?? ''}`;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      tag_name: 'v3.4.0', name: 'v3.4.0', published_at: '2026-10-17T00:00:00Z', body: '',
      assets: [
        { name: 'dojo-platform.zip', browser_download_url: 'https://example.invalid/dojo-platform.zip', size: 1000 },
        { name: ARTIFACT_MANIFEST_ASSET, browser_download_url: 'https://example.invalid/dojo-platform.zip.sha256', size: 90 },
      ],
    }), { status: 200 })));
    installPlatformTreeSpy.mockReset();
    installPlatformTreeSpy.mockImplementation(async () => ({ ok: true, backupDir: null }));
  });

  afterEach(() => {
    process.env.PATH = savedPath;
    vi.unstubAllGlobals();
    updateNow();
    cleanDojo();
    fs.rmSync(work, { recursive: true, force: true });
  });

  it('waits while an agent is mid-turn, and installs once it goes quiet', async () => {
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    const r = await pressing;
    expect(r.ok).toBe(true);
    expect(r.waiting).toEqual(['Main']);
    expect(r.message).toBe(waitingWords('3.4.0', ['Main']));
    expect(r.newVersion).toBe('3.4.0');
    expect(r.previousVersion).toBe('3.3.3');
    expect(installPlatformTreeSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dojo, 'rollback.lock'))).toBe(false);
    activeRuns.delete(MAIN);
    await vi.waitFor(() => expect(installPlatformTreeSpy).toHaveBeenCalled(), { timeout: 7_000 });
  }, 30_000);

  it('"Update now" installs at once, while the agent is still busy', async () => {
    activeRuns.add(MAIN);
    let busyAtInstall: string[] | null = null;
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    installPlatformTreeSpy.mockImplementationOnce(async () => { busyAtInstall = busyWith(); return { ok: true, backupDir: null }; });
    expect(updateNow()).toBe(true);
    const r = await pressing;
    expect(r.ok).toBe(true);
    await vi.waitFor(() => expect(installPlatformTreeSpy).toHaveBeenCalled(), { timeout: 7_000 });
    expect(busyAtInstall).toEqual(['Main']);
  }, 30_000);

  it('installs at once when nothing is busy', async () => {
    const r = await applyUpdate('stable');
    expect(r.ok).toBe(true);
    expect(r.waiting).toBeUndefined();
    expect(r.message).toBe('Updated from 3.3.3 to 3.4.0. Server is restarting...');
    expect(r.previousVersion).toBe('3.3.3');
    expect(r.newVersion).toBe('3.4.0');
    expect(installPlatformTreeSpy).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('a second press while one waits answers the same and downloads nothing', async () => {
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    const first = await pressing;
    expect(first.ok).toBe(true);
    expect(first.waiting).toEqual(['Main']);
    const second = await applyUpdate('stable');
    expect(second).toEqual(first);
    const downloads = fs.readFileSync(path.join(work, 'curl-count'), 'utf8').trim().split('\n').filter((l) => l.length > 0).length;
    expect(downloads).toBe(1);
    updateNow();
    await vi.waitFor(() => expect(updateWaiting()).toBeNull(), { timeout: 10_000 });
  }, 30_000);

  const versionWaiting = async (): Promise<UpdateWait | null> =>
    ((await updateRouter.request('/version')).json() as Promise<{ data: { waiting: UpdateWait | null } }>).then(r => r.data.waiting);
  const nowStarted = async (): Promise<boolean> =>
    ((await updateRouter.request('/now', { method: 'POST' })).json() as Promise<{ data: { started: boolean } }>).then(r => r.data.started);

  it('the version route says what the waiting update waits for', async () => {
    expect(await versionWaiting()).toBeNull();
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(async () => expect(await versionWaiting()).toMatchObject({ target: '3.4.0', waitingFor: ['Main'] }), { timeout: 10_000 });
    const waiting = await versionWaiting();
    expect(waiting?.since).toEqual(expect.any(String));
    activeRuns.delete(MAIN);
    await vi.waitFor(async () => expect(await versionWaiting()).toBeNull(), { timeout: 10_000 });
    await pressing;
  }, 30_000);

  it('the version route carries the failure of an update that waited', async () => {
    const failure = async (): Promise<unknown> =>
      ((await updateRouter.request('/version')).json() as Promise<{ data: { waitFailed?: unknown } }>).then(r => r.data.waitFailed ?? null);
    installPlatformTreeSpy.mockImplementation(async () => ({ ok: false, message: 'disk is full', status: 500 }));
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    await pressing;
    expect(await failure()).toBeNull();
    activeRuns.delete(MAIN);
    await vi.waitFor(async () => expect(await failure()).toEqual({ target: '3.4.0', message: 'disk is full' }), { timeout: 10_000 });
    expect(ownerToldOf('update-failed:3.4.0')).toBe(true);
    expect(toldWords('update-failed:3.4.0')).toContain('3.4.0');
    expect(standingOwnerNotices().map((n) => n.cardKey)).toContain('update-failed:3.4.0');
  }, 30_000);

  it('"Update now" ends the wait, and says false when nothing waits', async () => {
    expect(await nowStarted()).toBe(false);
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    expect(await nowStarted()).toBe(true);
    await vi.waitFor(() => expect(installPlatformTreeSpy).toHaveBeenCalled(), { timeout: 7_000 });
    const r = await pressing;
    expect(r.ok).toBe(true);
  }, 30_000);
});