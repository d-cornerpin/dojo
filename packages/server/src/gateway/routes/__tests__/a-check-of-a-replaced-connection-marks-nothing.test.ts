// The owner changes a provider's key while an older check is still waiting for its answer: the old answer does
// not mark the provider as working, and the list it read is not stored.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));
const key = { value: 'sk-old' };
vi.mock('../../../config/loader.js', () => ({ getProviderCredential: () => key.value }));
vi.mock('../../../agent/model.js', () => ({ resolveOpenAIBaseUrl: (u: string) => u, THINKING_OUTPUT_FLOOR_TOKENS: 4096 }));

import { runMigrations } from '../../../db/migrations.js';
import { providerValidateRouter } from '../provider-validate.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('p', 'P', 'openai-compatible', 'https://api.example.com/v1', 'api_key')").run();
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe('a check overtaken by a new key', () => {
  it('is refused and leaves the provider unchecked', async () => {
    vi.stubGlobal('fetch', async () => { key.value = 'sk-new'; return new Response(JSON.stringify({ data: [] })); });
    const res = await providerValidateRouter.request('/providers/p/validate', { method: 'POST' });
    expect(res.status).toBe(409);
    expect(mockDb.current!.prepare("SELECT is_validated FROM providers WHERE id = 'p'").get()).toEqual({ is_validated: 0 });
  });

  it('stores none of the models the old key listed', async () => {
    mockDb.current!.prepare("UPDATE providers SET type = 'openai', base_url = NULL WHERE id = 'p'").run();
    vi.stubGlobal('fetch', async () => { key.value += '-changed'; return new Response(JSON.stringify({ data: [{ id: 'gpt-example' }] })); });
    expect((await providerValidateRouter.request('/providers/p/validate', { method: 'POST' })).status).toBe(409);
    expect(mockDb.current!.prepare("SELECT COUNT(*) AS n FROM models WHERE provider_id = 'p'").get()).toEqual({ n: 0 });
  });
});
