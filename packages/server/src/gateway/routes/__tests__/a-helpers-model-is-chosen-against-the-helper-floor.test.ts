// A door that sets or narrows an existing agent's model judges it by that agent's own floor:
// a helper passes at 32K, a main agent still needs 64K.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { Hono } from 'hono';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { agentsRouter } from '../agents.js';
import { configRouter } from '../config.js';

const configApp = new Hono().route('/config', configRouter);
const db = (): Database.Database => mockDb.current!;
const setModel = (agentId: string, modelId: string) => agentsRouter.request(`/${agentId}/model`, {
  method: 'PATCH', body: JSON.stringify({ modelId }), headers: { 'content-type': 'application/json' },
});
const setNumCtx = (id: string, override: number) => configApp.request(`/config/models/${id}/num-ctx`, {
  method: 'PATCH', body: JSON.stringify({ override }), headers: { 'content-type': 'application/json' },
});
const modelOf = (agentId: string) => db().prepare('SELECT model_id FROM agents WHERE id = ?').pluck().get(agentId) as string | null;
const move = (agentId: string, modelId: string) => db().prepare('UPDATE agents SET model_id = ? WHERE id = ?').run(modelId, agentId);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test'); }));
  mockDb.current = new Database(':memory:');
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('local', 'Local', 'openai-compatible', 'http://127.0.0.1:1/v1', 'none', 1)").run();
  const model = (id: string, window: number): void => {
    db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
      VALUES (?, 'local', ?, ?, '["chat","tools"]', ?, 1)`).run(id, id, id, window);
  };
  model('m-main', 128_000);
  model('m-40k', 40_000);
  model('m-20k', 20_000);
  model('m-wide', 131_072);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('main', 'Main', 'm-main', 'idle', '{}')").run();
  // A helper is an agent row whose parent_agent is the main agent's id.
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, parent_agent) VALUES ('helper', 'Helper', 'm-main', 'idle', '{}', 'main')").run();
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe("a door that sets or narrows an agent's model judges it by that agent's floor", () => {
  it('a helper is moved onto a 40K model through its model door', async () => {
    const res = await setModel('helper', 'm-40k');
    expect(res.status).toBe(200);
    expect(modelOf('helper')).toBe('m-40k');
  });

  it('the main agent is refused the same 40K model with the 64K sentence', async () => {
    const res = await setModel('main', 'm-40k');
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toContain('64K');
    expect(modelOf('main')).toBe('m-main');
  });

  it('a helper is refused a 20K model with its own 32K sentence', async () => {
    const res = await setModel('helper', 'm-20k');
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toContain('32K');
    expect(modelOf('helper')).toBe('m-main');
  });

  it('narrowing a model a main agent runs on to 40K is refused; the same narrowing for a helper alone is accepted', async () => {
    move('main', 'm-wide');
    move('helper', 'm-wide');
    const refused = await setNumCtx('m-wide', 40_000);
    expect(refused.status).toBe(409);
    expect(db().prepare('SELECT num_ctx_override FROM models WHERE id = ?').pluck().get('m-wide')).toBeNull();
    move('main', 'm-main');
    expect((await setNumCtx('m-wide', 40_000)).status).toBe(200);
    expect(db().prepare('SELECT num_ctx_override FROM models WHERE id = ?').pluck().get('m-wide')).toBe(40_000);
  });
});
