// Switching a model off moves its agents. When the model picked for them is itself switched off while its memory
// fit is still being checked, nothing is switched off.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
const during: { probe: () => void } = { probe: () => undefined };
vi.mock('../../../agent/local-model-fit.js', async (orig) => ({
  ...(await orig<typeof import('../../../agent/local-model-fit.js')>()),
  localModelFit: async () => { during.probe(); return null; },
}));

import { runMigrations } from '../../../db/migrations.js';
import { modelsRouter } from '../models.js';

const db = (): Database.Database => mockDb.current!;
beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  db().prepare("DELETE FROM models WHERE id = 'auto'").run();
  db().prepare("INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('cloud', 'Cloud', 'anthropic', 'api_key', 1)").run();
  const m = db().prepare('INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, input_cost_per_m, is_enabled) VALUES (?, ?, ?, ?, ?, ?, ?, 1)');
  m.run('m-a', 'cloud', 'A', 'a', '["chat","tools"]', 200000, 1);
  m.run('m-b', 'cloud', 'B', 'b', '["chat","tools"]', 200000, 2);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('agent-a', 'A', 'm-a', 'idle', '{}')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; during.probe = () => undefined; });

describe('a second switch-off during the first', () => {
  it('leaves the first model on and the agent where it was', async () => {
    let probes = 0;
    during.probe = () => { if (++probes === 2) db().prepare("UPDATE models SET is_enabled = 0 WHERE id = 'm-b'").run(); };
    const res = await modelsRouter.request('/models/disable', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelIds: ['m-a'] }) });
    expect(res.status).toBe(409);
    expect(db().prepare("SELECT is_enabled FROM models WHERE id = 'm-a'").get()).toEqual({ is_enabled: 1 });
    expect(db().prepare("SELECT model_id FROM agents WHERE id = 'agent-a'").get()).toEqual({ model_id: 'm-a' });
  });
});
