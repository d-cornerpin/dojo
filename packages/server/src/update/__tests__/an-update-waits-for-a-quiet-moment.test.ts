// A waiting update holds its install until `busyWith()` is empty, or the owner's "Update now" ends the wait.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UpdateWait } from '../quiet-moment.js';
import { releaseBox } from './release-box.js';
import { versionAt } from './safe-install-fixtures.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

// The real `applyUpdate` and the real installer run, with only the edges a unit run cannot own stood in for:
// GitHub, `curl` and `npm` (release-box.ts), the checksum check, the watchdog refresh.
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
const { updateWaiting, updateNow, waitingWords } = await import('../quiet-moment.js');
const { applyUpdate, updateRouter } = await import('../../gateway/routes/update.js');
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
  activeRuns.clear();
  connection.getDb().prepare("UPDATE agents SET status = 'idle'").run();
});

describe('an update waits for a quiet moment', () => {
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
  const box = releaseBox(home);
  const installed = (): string | null => versionAt(box.platform);
  const swapped = (): Promise<void> => vi.waitFor(() => expect(installed()).toBe('3.4.0'), { timeout: 7_000 });

  beforeAll(() => {
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => { box.setUp(); });

  afterEach(async () => {
    updateNow();
    await box.tearDown();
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
    expect(installed()).toBe('3.3.3');
    expect(box.runs('npm'), 'everything slow is done before the wait').toBe(1);
    expect(fs.existsSync(path.join(box.dojo, 'rollback.lock')), 'Roll Back still works while it waits').toBe(false);
    activeRuns.delete(MAIN);
    await swapped();
  }, 30_000);

  it('waits for a turn that starts while the new version is being prepared', async () => {
    box.setUp({ npm: 'sleep 2' });
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(box.runs('npm')).toBe(1), { timeout: 10_000 });
    activeRuns.add(MAIN);
    expect((await pressing).waiting).toEqual(['Main']);
    expect(installed()).toBe('3.3.3');
    activeRuns.delete(MAIN);
    await swapped();
  }, 30_000);

  it('"Update now" installs at once, while the agent is still busy', async () => {
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    expect(updateNow()).toBe(true);
    const r = await pressing;
    expect(r.ok).toBe(true);
    await swapped();
  }, 30_000);

  it('installs at once when nothing is busy', async () => {
    const r = await applyUpdate('stable');
    expect(r.ok).toBe(true);
    expect(r.waiting).toBeUndefined();
    expect(r.message).toBe('Updated from 3.3.3 to 3.4.0. Server is restarting...');
    expect(r.previousVersion).toBe('3.3.3');
    expect(r.newVersion).toBe('3.4.0');
    expect(installed()).toBe('3.4.0');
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
    expect(box.runs('curl')).toBe(1);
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
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    await pressing;
    expect(await failure()).toBeNull();
    // A Roll Back that is still running (this live process holds its lock) when the wait ends.
    const lock = path.join(box.dojo, 'rollback.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    activeRuns.delete(MAIN);
    await vi.waitFor(async () => expect(await failure()).toMatchObject({ target: '3.4.0', message: expect.stringContaining('already running') }), { timeout: 10_000 });
    expect(installed()).toBe('3.3.3');
    expect(ownerToldOf('update-failed:3.4.0')).toBe(true);
    expect(toldWords('update-failed:3.4.0')).toContain('3.4.0');
    expect(standingOwnerNotices().map((n) => n.cardKey)).toContain('update-failed:3.4.0');
  }, 30_000);

  it('the version route gives no earlier try\'s outcome while a new one is on the way', async () => {
    const episode = async (): Promise<unknown> =>
      ((await updateRouter.request('/version')).json() as Promise<{ data: { episode: unknown } }>).then(r => r.data.episode);
    fs.writeFileSync(path.join(box.dojo, 'update-state.json'), JSON.stringify({ phase: 'rolled-back', targetVersion: '3.4.0' }));
    expect(await episode()).toMatchObject({ phase: 'rolled-back' });
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    await pressing;
    expect(await episode()).toBeNull();
    updateNow();
    await swapped();
  }, 30_000);

  it('"Update now" ends the wait, and says false when nothing waits', async () => {
    expect(await nowStarted()).toBe(false);
    activeRuns.add(MAIN);
    const pressing = applyUpdate('stable');
    await vi.waitFor(() => expect(updateWaiting()).not.toBeNull(), { timeout: 10_000 });
    expect(await nowStarted()).toBe(true);
    await swapped();
    const r = await pressing;
    expect(r.ok).toBe(true);
  }, 30_000);
});
