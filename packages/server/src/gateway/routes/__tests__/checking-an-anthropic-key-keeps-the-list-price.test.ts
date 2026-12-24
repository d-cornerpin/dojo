// Pressing Validate on an Anthropic provider refreshes a listed model's window and output cap and leaves
// its price to the price list sync.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current!,
  closeDb: vi.fn(),
}));
vi.mock('../../../config/loader.js', () => ({ getProviderCredential: () => 'test-key' }));
vi.mock('../../../services/litellm-pricing-sync.js', () => ({ syncLitellmPricing: async () => ({}) }));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    models = { list: async () => ({ data: [{ id: 'claude-opus-4-5', max_input_tokens: 200_000, max_tokens: 64_000 }] }) };
  },
}));

import { runMigrations } from '../../../db/migrations.js';
import { providerValidateRouter } from '../provider-validate.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('checking an Anthropic key', () => {
  it('updates a listed model window and cap and keeps the price the list gave it', async () => {
    const db = mockDb.current!;
    db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('anth', 'Anthropic', 'anthropic', 'api_key')`).run();
    db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, input_cost_per_m, output_cost_per_m, price_set_by_owner, is_enabled)
      VALUES ('m1', 'anth', 'Claude Opus 4.5', 'claude-opus-4-5', '["chat"]', 5, 25, 0, 0)`).run();

    const res = await providerValidateRouter.request('/providers/anth/validate', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);

    const r = db.prepare('SELECT context_window AS cw, max_output_tokens AS mo, input_cost_per_m AS ci, output_cost_per_m AS co FROM models WHERE id = ?').get('m1');
    expect(r).toEqual({ cw: 200_000, mo: 64_000, ci: 5, co: 25 });
  });
});
