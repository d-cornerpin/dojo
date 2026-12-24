// Setup adds the local Ollama's models by what the local provider holds, not by what any server holds.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current!,
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../services/ollama.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getOllamaModelInfo: async () => null }));

import { runMigrations } from '../../../db/migrations.js';
import { setupDepsRouter } from '../setup-deps.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  mockDb.current.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('far', 'Remote Ollama', 'ollama', 'http://example.com:11434', 'none')").run();
  mockDb.current.prepare("INSERT INTO models (id, provider_id, name, api_model_id) VALUES ('far-model', 'far', 'tiny:1b', 'tiny:1b')").run();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ models: [{ name: 'tiny:1b' }] })));
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe('adding the local Ollama models', () => {
  it('adds one that a remote server also holds', async () => {
    const res = await setupDepsRouter.request('/ollama/auto-configure', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(mockDb.current!.prepare("SELECT COUNT(*) AS n FROM models WHERE api_model_id = 'tiny:1b'").get()).toEqual({ n: 2 });
  });
});
