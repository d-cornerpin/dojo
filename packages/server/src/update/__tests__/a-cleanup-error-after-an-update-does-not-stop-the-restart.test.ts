// An update that is installed restarts Dojo, also when its work folder cannot be removed.
import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseBox } from './release-box.js';
import { versionAt } from './safe-install-fixtures.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../artifact-integrity.js', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  fetchArtifactManifest: async () => 'x',
  verifyArtifactAgainstManifest: async () => ({ outcome: 'verified', digest: 'x' }),
}));
vi.mock('../../services/watchdog-refresh.js', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  refreshBundledWatchdog: async () => ({ refreshed: false, reason: 'test' }),
}));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'cleanup-error-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
(await import('../../db/migrations.js')).runMigrations();
const { applyUpdate } = await import('../../gateway/routes/update.js');
const { readMarker } = await import('../../update-state.js');

afterAll(() => {
  connection.closeDb();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

describe('an update whose work folder cannot be removed', () => {
  it('says it is installed, records the start of the new version and restarts', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const box = releaseBox(home);
    // npm runs in the prepared program; the read-only folder beside it is what is left after the swap.
    box.setUp({ npm: 'mkdir ../stuck && touch ../stuck/file && chmod 500 ../stuck' });
    const r = await applyUpdate('stable');
    expect(r.message).toBe('Updated from 3.3.3 to 3.4.0. Server is restarting...');
    expect(versionAt(box.platform)).toBe('3.4.0');
    expect(readMarker()?.phase).toBe('booting-new');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 5_000 });

    const work = fs.readdirSync(box.dojo).find((n) => n.startsWith('platform.staging-'));
    expect(work, 'the folder really was stuck').toBeDefined();
    fs.chmodSync(path.join(box.dojo, work!, 'dojo-platform', 'stuck'), 0o700);
    fs.rmSync(path.join(box.dojo, work!), { recursive: true });
    await box.tearDown();
  }, 60_000);
});
