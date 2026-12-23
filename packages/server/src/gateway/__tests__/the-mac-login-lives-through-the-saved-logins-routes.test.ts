// The sudo advice (agent/brokers/sudo-copy.ts) names one saved login: service `mac`, field `password`.
// This proves that login's whole life through the real routes, and that no answer carries the password.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';

const mockDb: { current: Database.Database | null } = { current: null };
const KEY = crypto.randomBytes(32).toString('hex');

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-mac-login-routes-test', 'dojo.db'),
  };
});

vi.mock('../../config/loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config/loader.js')>();
  return { ...actual, getCredentialMasterKey: () => Buffer.from(KEY, 'hex') };
});

// The routes try a `mac` password on the Mac; here the Mac takes every one. No test runs sudo.
vi.mock('../../credentials/mac-password.js', () => ({ checkMacPassword: vi.fn(async () => ({ works: true })) }));

import { runMigrations } from '../../db/migrations.js';
import { getCredentialByService } from '../../credentials/store.js';
import { credentialsRouter } from '../routes/credentials.js';

const FIRST = 'pw-one';
const SECOND = 'pw-two';

const post = (body: unknown) => credentialsRouter.request('/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const patch = (id: string, body: unknown) => credentialsRouter.request(`/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const list = () => credentialsRouter.request('/');
const remove = (id: string) => credentialsRouter.request(`/${id}`, { method: 'DELETE' });

/** The stored blob of a service, read without going through the route under test. */
const stored = (service: string): Record<string, unknown> => getCredentialByService(service, null)!.credentials;

const names = (text: string): string[] =>
  (JSON.parse(text) as { data: { credentials: { service_name: string }[] } }).data.credentials.map(r => r.service_name);

/** Create the mac login through the route, and answer with its id. */
async function createMac(): Promise<string> {
  const res = await post({ service_name: 'mac', credentials: { password: FIRST } });
  if (res.status !== 200) throw new Error(`the mac login was not created: ${res.status}`);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});

describe('the mac login lives through the saved-logins routes', () => {
  it('is created by POST, and the answer never carries the password', async () => {
    const res = await post({ service_name: 'mac', credentials: { password: FIRST } });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(FIRST);
    expect(stored('mac')).toEqual({ password: FIRST });
  });

  it('is listed by name, and the list never carries the password', async () => {
    await createMac();
    const text = await (await list()).text();
    expect(text).not.toContain(FIRST);
    expect(names(text)).toContain('mac');
  });

  it('is rotated by a password-only PATCH, and a login that also had a site keeps it', async () => {
    const res = await patch(await createMac(), { credentials: { password: SECOND } });
    expect(res.status).toBe(200);
    expect(stored('mac')).toEqual({ password: SECOND });

    // The same password-only PATCH on a login that also carries a site: unmentioned, so kept.
    const site = await post({ service_name: 'the filled site', credentials: { site: 'example.invalid', password: 'site-pw' } });
    const siteId = ((await site.json()) as { data: { id: string } }).data.id;
    await patch(siteId, { credentials: { password: 'site-pw-2' } });
    expect(stored('the filled site')).toEqual({ site: 'example.invalid', password: 'site-pw-2' });
  });

  it('is removed by DELETE, gone from the stored value and from the list', async () => {
    const res = await remove(await createMac());
    expect(res.status).toBe(200);
    expect(getCredentialByService('mac', null)).toBeNull();
    expect(names(await (await list()).text())).not.toContain('mac');
  });

  it('refuses a second POST for the same name and keeps the first password', async () => {
    expect((await post({ service_name: 'mac', credentials: { password: FIRST } })).status).toBe(200);
    expect((await post({ service_name: 'mac', credentials: { password: SECOND } })).status).toBe(409);
    expect(stored('mac')).toEqual({ password: FIRST });
  });
});
