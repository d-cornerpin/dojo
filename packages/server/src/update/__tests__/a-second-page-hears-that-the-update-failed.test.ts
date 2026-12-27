// Two pages press Update: the second is told which version is coming, and when that install fails before the first
// press was answered, the version route says so too, so both pages hear it.
import { it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseBox } from './release-box.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../artifact-integrity.js', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  fetchArtifactManifest: async () => 'x',
  verifyArtifactAgainstManifest: async () => ({ outcome: 'verified', digest: 'x' }),
}));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'second-page-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { updateRouter } = await import('../../gateway/routes/update.js');
const { ownerToldOf } = await import('../../healer/owner-notices.js');
const box = releaseBox(home);

beforeAll(() => { migrations.runMigrations(); });
afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => { box.setUp({ npm: 'sleep 2; exit 1' }); });
afterEach(async () => { await box.tearDown(); });

const press = async () => (await updateRouter.request('/apply', { method: 'POST' })).json();

it('a failed update is heard by the page that pressed second', async () => {
  const first = press();
  await vi.waitFor(() => expect(box.runs('npm')).toBe(1), { timeout: 10_000 });
  expect(await press()).toMatchObject({ ok: true, data: { newVersion: '3.4.0', previousVersion: '3.3.3' } });
  expect(await first).toMatchObject({ ok: false });
  expect(await (await updateRouter.request('/version')).json()).toMatchObject({ data: { waitFailed: { target: '3.4.0' } } });
  expect(ownerToldOf('update-failed:3.4.0'), 'the first page already said it').toBe(false);
}, 30_000);
