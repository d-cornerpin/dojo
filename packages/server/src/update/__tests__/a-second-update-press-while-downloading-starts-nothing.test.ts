// A second press of the owner's Update button while the first update is still downloading starts no second download.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'second-press-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { applyUpdate } = await import('../../gateway/routes/update.js');
const { ARTIFACT_MANIFEST_ASSET } = await import('../artifact-integrity.js');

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
  const dojo = path.join(home, '.dojo');
  const platform = path.join(dojo, 'platform');
  const work = path.join(home, 'second-press');
  const savedPath = process.env.PATH;

  function cleanDojo(): void {
    for (const n of fs.existsSync(dojo) ? fs.readdirSync(dojo) : []) {
      if (n === 'platform' || n.startsWith('platform.') || n.startsWith('update-state') || n === 'rollback.lock') {
        fs.rmSync(path.join(dojo, n), { recursive: true, force: true });
      }
    }
  }

  // How many downloads the stand-in `curl` has been asked for.
  function curlRuns(): number {
    try {
      return fs.readFileSync(path.join(work, 'curl-count'), 'utf8').split('\n').filter((l) => l.length > 0).length;
    } catch {
      return 0;
    }
  }

  beforeAll(() => {
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    cleanDojo();
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    makeTree(platform, '3.3.3', { native: true });
    // The release: a whole platform tree at the newer version, zipped as a real release would be.
    makeTree(path.join(work, 'zipsrc', 'dojo-platform', 'platform'), '3.4.0');
    execFileSync('zip', ['-qr', path.join(work, 'release.zip'), 'dojo-platform'], { cwd: path.join(work, 'zipsrc') });
    // A stand-in `curl`: holds each download long enough for a second press to land while it runs,
    // copies the zip built above, and counts every download it makes.
    const bin = path.join(work, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'curl'),
      `#!/bin/sh\necho run >> "${path.join(work, 'curl-count')}"\nsleep 2\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then cp "${path.join(work, 'release.zip')}" "$2"; shift; fi; shift; done\n`,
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
    cleanDojo();
    fs.rmSync(work, { recursive: true, force: true });
  });

  it('a press while the download runs answers about that download and starts nothing', async () => {
    const first = applyUpdate('stable');
    await vi.waitFor(() => expect(curlRuns()).toBe(1), { timeout: 10_000 });
    const second = await applyUpdate('stable');
    expect(second.ok).toBe(true);
    expect(second.message).toMatch(/already (on its way|downloading)/i);
    const r = await first;
    expect(r.ok).toBe(true);
    expect(curlRuns()).toBe(1);
  }, 30_000);

  it('once the first update is over, a new press starts a download again', async () => {
    const first = await applyUpdate('stable');
    expect(first.ok).toBe(true);
    const second = await applyUpdate('stable');
    expect(second.ok).toBe(true);
    expect(curlRuns()).toBe(2);
  }, 30_000);
});
