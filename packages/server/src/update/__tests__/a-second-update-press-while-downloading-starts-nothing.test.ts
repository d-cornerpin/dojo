// A second press of the owner's Update button while the first update is still downloading starts no second download.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseBox } from './release-box.js';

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
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'second-press-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { applyUpdate } = await import('../../gateway/routes/update.js');

beforeAll(() => {
  migrations.runMigrations();
  connection.getDb().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Main', 'idle')").run(MAIN);
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

describe('a second Update press while the first is still downloading', () => {
  const box = releaseBox(home);

  beforeAll(() => {
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    box.setUp({ curl: 'sleep 2' });   // long enough for a second press to land while it runs
    installPlatformTreeSpy.mockReset();
    installPlatformTreeSpy.mockImplementation(async () => ({ ok: true, backupDir: null }));
  });

  afterEach(() => box.tearDown());

  it('a press while the download runs answers about that download and starts nothing', async () => {
    const first = applyUpdate('stable');
    await vi.waitFor(() => expect(box.runs('curl')).toBe(1), { timeout: 10_000 });
    const second = await applyUpdate('stable');
    expect(second.ok).toBe(true);
    expect(second.message).toMatch(/already (on its way|downloading)/i);
    const r = await first;
    expect(r.ok).toBe(true);
    expect(box.runs('curl')).toBe(1);
  }, 30_000);

  it('once the first update is over, a new press starts a download again', async () => {
    const first = await applyUpdate('stable');
    expect(first.ok).toBe(true);
    const second = await applyUpdate('stable');
    expect(second.ok).toBe(true);
    expect(box.runs('curl')).toBe(2);
  }, 30_000);
});
