// After an update the agent's check_for_update must read the cache written for the NEW version, not the
// one the old version left behind, and must name what changed in the version now installed.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'after-update-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const { getCurrentVersion } = await import('../../../gateway/routes/update.js');
const { setConfigValue } = await import('../../../config/config-value.js');
const { platformHandlers } = await import('../../../agent/tools/cat/platform.js');

const RUNNING = getCurrentVersion();
const NOTES = `## What is new\n${'y'.repeat(1200)}`;

const fetchStub = vi.fn(async () => new Response(JSON.stringify({
  tag_name: `v${RUNNING}`, name: 'Big', published_at: '2026-01-01T00:00:00Z', body: NOTES, assets: [],
}), { status: 200 }));

beforeAll(() => {
  migrations.runMigrations();
  vi.stubGlobal('fetch', fetchStub);
});

afterAll(() => {
  vi.unstubAllGlobals();
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function call(): Promise<{ content: string; isError: boolean }> {
  return platformHandlers.check_for_update({ agentId: 'a1', name: 'check_for_update', args: {}, callId: 'c', toolCall: {} as never });
}

describe('after an update the agent reads what changed', () => {
  it('a cache written by another version is refreshed and answers what changed', async () => {
    setConfigValue('update_check_cache', JSON.stringify({
      currentVersion: '0.0.1', latestVersion: '0.0.1', updateAvailable: false, channel: 'stable',
      checkedAt: new Date().toISOString(), releaseNotes: 'old notes',
    }));
    fetchStub.mockClear();
    const out = await call();
    expect(fetchStub).toHaveBeenCalled();
    expect(out.content).toContain('What changed in this version');
    expect(out.content).toContain(NOTES.slice(0, 1000));
    expect(out.content).toContain(`The DOJO is on the latest version (${RUNNING})`);
    expect(out.content).not.toContain('0.0.1');
  });

  it('a cache written by the running version needs no fetch and answers what changed', async () => {
    setConfigValue('update_check_cache', JSON.stringify({
      currentVersion: RUNNING, latestVersion: RUNNING, updateAvailable: false, channel: 'stable',
      checkedAt: new Date().toISOString(), releaseNotes: NOTES,
    }));
    fetchStub.mockClear();
    const out = await call();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(out.content).toContain('What changed in this version');
    expect(out.content).toContain(NOTES.slice(0, 1000));
  });

  it('a cache by the running version whose latest is lower names no changes', async () => {
    setConfigValue('update_check_cache', JSON.stringify({
      currentVersion: RUNNING, latestVersion: '0.0.1', updateAvailable: false, channel: 'stable',
      checkedAt: new Date().toISOString(), releaseNotes: NOTES,
    }));
    fetchStub.mockClear();
    const out = await call();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(out.content).not.toContain('What changed');
  });
});
