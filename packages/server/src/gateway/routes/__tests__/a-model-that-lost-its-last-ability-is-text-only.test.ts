// A model whose last ability is taken away, by a refusal or on its card, is a text model, not an unknown one: an
// unknown one is sent the same refused thing again.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../../db/migrations.js';
import { getModelCapabilities, removeCapability } from '../../../services/capabilities.js';
import { modelSettingsRouter } from '../model-settings.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'none')").run();
  mockDb.current.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities) VALUES ('m', 'p', 'M', 'm', 1, '["tools"]')`).run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a model that lost its last ability', () => {
  it('by a refusal is text only', () => {
    expect(removeCapability('m', 'tools')).toBe(true);
    expect(getModelCapabilities('m')).toEqual(['text']);
  });

  it('on its card is text only', async () => {
    const res = await modelSettingsRouter.request('/models/m/capabilities', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"capabilities":[]}' });
    expect(res.status).toBe(200);
    expect(getModelCapabilities('m')).toEqual(['text']);
  });
});
