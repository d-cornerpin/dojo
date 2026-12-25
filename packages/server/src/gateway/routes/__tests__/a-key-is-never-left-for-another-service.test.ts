// A provider that is deleted, or saved again as a server without a key, leaves no key behind, so the check of the next
// server under that name sends none.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'provider-key-'));
process.env.DOJO_HOME = home;
const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { runMigrations } = await import('../../../db/migrations.js');
const { getProviderCredential } = await import('../../../config/loader.js');
const { providersRouter } = await import('../providers.js');
const { providerValidateRouter } = await import('../provider-validate.js');

const auth: Array<string | null> = [];
const save = (more: object) => providersRouter.request('/providers', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: 'mine', name: 'Mine', type: 'openai-compatible', baseUrl: 'https://one.example.com/v1', authType: 'api_key', credential: 'sk-one', ...more }),
});

beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  auth.length = 0;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => { auth.push(new Headers(init?.headers).get('authorization')); return new Response('{"data":[]}'); });
  await save({});
  expect(getProviderCredential('mine')).toBe('sk-one');
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the key of a provider', () => {
  it('goes when the provider is saved again without one, and the check sends none', async () => {
    await save({ baseUrl: 'http://two.example.com/v1', authType: 'none', credential: undefined });
    expect(getProviderCredential('mine')).toBeNull();
    expect((await providerValidateRouter.request('/providers/mine/validate', { method: 'POST' })).status).toBe(200);
    expect(auth).toEqual([null]);
  });

  it('goes with a deleted provider', async () => {
    expect((await providersRouter.request('/providers/mine', { method: 'DELETE' })).status).toBe(200);
    expect(getProviderCredential('mine')).toBeNull();
  });
});
