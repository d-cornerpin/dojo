// Adding a Claude provider stores what Anthropic lists, with each model's abilities and the public list's
// price. A list that cannot be read adds no model, and refuses the key when it is checked.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));
vi.mock('../../../config/loader.js', () => ({ getProviderCredential: () => 'test-key', setProviderCredential: () => undefined }));
vi.mock('../../../agent/model.js', () => ({ clearClientCache: () => undefined, resolveOpenAIBaseUrl: (u: string) => u, THINKING_OUTPUT_FLOOR_TOKENS: 4096 }));
const listed: { current: string[] | null } = { current: null };
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    static APIError = class extends Error {};
    messages = { create: async () => ({}) };
    models = { list: async () => { if (!listed.current) throw new Error('401 invalid x-api-key'); return { data: listed.current.map((id) => ({ id })) }; } };
  },
}));

import { runMigrations } from '../../../db/migrations.js';
import { providersRouter } from '../providers.js';
import { providerValidateRouter } from '../provider-validate.js';

const add = () => providersRouter.request('/providers', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: 'anth', name: 'Anthropic', type: 'anthropic', authType: 'api_key', credential: 'sk-x' }),
});
const rows = () => mockDb.current!.prepare(
  "SELECT api_model_id AS id, capabilities AS caps, input_cost_per_m AS ci, output_cost_per_m AS co FROM models WHERE provider_id = 'anth'",
).all();

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
    'claude-opus-5-6': { litellm_provider: 'anthropic', input_cost_per_token: 0.000004, output_cost_per_token: 0.00002 },
  })));
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe('adding a Claude provider', () => {
  it('stores a listed model able to see and think, at the list price', async () => {
    listed.current = ['claude-opus-5-6'];
    expect((await add()).status).toBe(201);
    await vi.waitFor(() => expect(rows()).toEqual([{ id: 'claude-opus-5-6', caps: '["tools","vision","thinking"]', ci: 4, co: 20 }]));
  });

  it('adds no model when the list cannot be read, and the check refuses the key', async () => {
    listed.current = null;
    expect((await add()).status).toBe(201);
    expect(rows()).toEqual([]);
    expect((await providerValidateRouter.request('/providers/anth/validate', { method: 'POST' })).status).toBe(400);
  });
});
