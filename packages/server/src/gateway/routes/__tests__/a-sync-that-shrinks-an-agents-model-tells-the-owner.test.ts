// A sync that lowers a window under an agent's floor moves nobody, and raises a card that waits for the owner,
// naming everybody who is on a model too small.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));
vi.mock('../../../config/loader.js', () => ({ getProviderCredential: () => null }));
const { broadcast } = vi.hoisted(() => ({ broadcast: vi.fn() }));
vi.mock('../../ws.js', () => ({ broadcast }));

import { runMigrations } from '../../../db/migrations.js';
import { providerValidateRouter } from '../provider-validate.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('p', 'P', 'openai-compatible', 'https://api.example.com/v1', 'none')").run();
  db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'Local', 'local', '[\"chat\"]', 131072, 1)").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('agent-a', 'Aide', 'm', 'idle', '{}')").run();
  db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('s', 'p', 'Tiny', 'tiny', '[\"chat\"]', 8192, 1)").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('agent-b', 'Old', 's', 'idle', '{}')").run();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: [{ id: 'local', context_length: 4096 }] })));
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe('a sync that shrinks a model an agent is on', () => {
  it('names the agent to the owner and leaves it where it is', async () => {
    expect((await providerValidateRouter.request('/providers/p/validate', { method: 'POST' })).status).toBe(200);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({
      cardKey: 'smallmodel:stuck', cardClass: 'action', error: expect.stringContaining('Aide (Local), Old (Tiny)'),
    }));
    expect(mockDb.current!.prepare("SELECT model_id FROM agents WHERE id = 'agent-a'").get()).toEqual({ model_id: 'm' });
  });
});
