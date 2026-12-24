// A provider stopped for refusing calls is dialled again once its owner saves a key or a check succeeds.
// Saving it again also leaves it unchecked and answers the provider in the shape a new one has.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));
vi.mock('../../../config/loader.js', () => ({ getProviderCredential: () => 'test-key', setProviderCredential: () => undefined }));
vi.mock('../../../agent/model.js', () => ({ clearClientCache: () => undefined, resolveOpenAIBaseUrl: (u: string) => u, THINKING_OUTPUT_FLOOR_TOKENS: 4096 }));

import { runMigrations } from '../../../db/migrations.js';
import { providersRouter } from '../providers.js';
import { providerEditRouter } from '../provider-edit.js';
import { providerValidateRouter } from '../provider-validate.js';
import { noteProviderFailure, mayDialProvider, __resetBreakersForTests } from '../../../providers/billing-breaker.js';

const body = { id: 'paid', name: 'Paid', type: 'openai-compatible', baseUrl: 'https://api.example.com/v1', authType: 'api_key' };
const save = (credential?: string) => providersRouter.request('/providers', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, credential }),
});
const stop = () => {
  noteProviderFailure('paid', 'API error 402: Insufficient Balance');
  noteProviderFailure('paid', 'API error 402: Insufficient Balance');
  expect(mayDialProvider('paid')).toBe(false);
};

beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  __resetBreakersForTests();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: [] })));
  await save('sk-old');
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe('a stopped provider', () => {
  it('is dialled again after a successful check', async () => {
    stop();
    expect((await providerValidateRouter.request('/providers/paid/validate', { method: 'POST' })).status).toBe(200);
    expect(mayDialProvider('paid')).toBe(true);
  });

  it('is dialled again after a new key is saved, and is unchecked until the next check', async () => {
    await providerValidateRouter.request('/providers/paid/validate', { method: 'POST' });
    stop();
    const answer = (await (await save('sk-new')).json()) as { data: { baseUrl: string; isValidated: boolean } };
    expect(mayDialProvider('paid')).toBe(true);
    expect(answer.data).toMatchObject({ baseUrl: 'https://api.example.com/v1', isValidated: false });
  });
  it('is dialled again after its key is changed on the edit form', async () => {
    stop();
    await providerEditRouter.request('/providers/paid', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ credential: 'sk-new' }),
    });
    expect(mayDialProvider('paid')).toBe(true);
  });
});
