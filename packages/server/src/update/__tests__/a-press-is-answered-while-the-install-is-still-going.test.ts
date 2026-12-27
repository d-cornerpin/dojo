// A press from away goes through a tunnel that ends a request after about 100 seconds: an install still going is
// answered "on its way", and a failure after that answer is kept for the page and told to the owner.
import { it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseBox } from './release-box.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../quiet-moment.js', async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), ANSWER_WITHIN_MS: 200 }));
vi.mock('../artifact-integrity.js', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  fetchArtifactManifest: async () => 'x',
  verifyArtifactAgainstManifest: async () => ({ outcome: 'verified', digest: 'x' }),
}));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'slow-press-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { updateRouter } = await import('../../gateway/routes/update.js');
const { toldWords } = await import('../../healer/owner-notices.js');
const box = releaseBox(home);

beforeAll(() => { migrations.runMigrations(); });
afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => { box.setUp({ npm: 'sleep 2; exit 1' }); });
afterEach(async () => { await box.tearDown(); });

it('a page opened while an update downloads is told which one is coming', async () => {
  const onTheWay = async () => (await (await updateRouter.request('/version')).json() as { data: { onTheWay: unknown } }).data.onTheWay;
  expect(await onTheWay()).toBeNull();
  await updateRouter.request('/apply', { method: 'POST' });
  expect(await onTheWay()).toEqual({ target: '3.4.0' });
  await vi.waitFor(async () => expect(await onTheWay()).toBeNull(), { timeout: 10_000 });
}, 30_000);

interface Answer { ok: boolean; data: { message: string; newVersion: string; waiting?: string[] } }
const waitFailed = async (): Promise<{ target: string; message: string } | null> =>
  ((await updateRouter.request('/version')).json() as Promise<{ data: { waitFailed: { target: string; message: string } | null } }>)
    .then((r) => r.data.waitFailed);

it.each([
  ['update', '3.4.0', () => updateRouter.request('/apply', { method: 'POST' })],
  ['roll back', '3.3.0', () => updateRouter.request('/rollback', { method: 'POST', body: JSON.stringify({ tag: 'v3.3.0' }) })],
])('%s: answers before the install ends, then keeps and tells its failure', async (_name, version, press) => {
  const answer = await (await press()).json() as Answer;
  expect(answer.ok).toBe(true);
  expect(answer.data.message).toContain('on its way');
  expect(answer.data.newVersion).toBe(version);
  expect(answer.data.waiting).toBeUndefined();
  expect(await waitFailed()).toBeNull();
  await vi.waitFor(async () => expect(await waitFailed()).toMatchObject({ target: version }), { timeout: 10_000 });
  expect(toldWords(`update-failed:${version}`)).toContain(version);
}, 30_000);
