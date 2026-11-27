// The Healer's two routine repairs run without the owner: it switches the model of, and ends, a helper an
// agent made, but never ends one kept for good. The main agent, a service agent, an owner-made agent,
// other update_agent fields and the same calls from a helper stay refused.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: vi.fn(async () => undefined) }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'healer-repairs-test-'));
vi.stubEnv('DOJO_HOME', home);
const { getDb, closeDb } = await import('../../db/connection.js');
const { runMigrations } = await import('../../db/migrations.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { executeTool } = await import('../../agent/tools/index.js');
const { toolResultOf } = await import('../../agent/tool-outcome.js');
const { getFilteredTools } = await import('../../agent/tools/surface.js');

const MANIFEST = JSON.stringify({ file_read: '*', file_write: '*', exec_allow: ['*'], exec_deny: [], network_domains: '*', max_processes: 5, can_spawn_agents: false, can_assign_permissions: false, system_control: [] });

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare("INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at) VALUES ('prov', 'Prov', 'openai', 'api_key', 1, datetime('now'), datetime('now'))").run();
  const model = db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
    VALUES (?, 'prov', ?, ?, '["text","tools"]', 65536, 8192, 1.0, 0, 1, datetime('now'), datetime('now'))`);
  model.run('mdl-a', 'Model A', 'a-1');
  model.run('mdl-b', 'Model B', 'b-1');
  const add = db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions, model_id, spawn_depth, created_by) VALUES (?, ?, 'idle', '{}', ?, ?, 'mdl-a', ?, ?)");
  add.run('agent-main', 'main', 'sensei', null, 0, 'system');
  add.run('agent-healer', 'healer', 'sensei', MANIFEST, 1, 'system');
  add.run('agent-helper', 'helper', 'apprentice', MANIFEST, 1, 'agent-main');
  add.run('agent-other', 'other', 'apprentice', MANIFEST, 1, 'agent-main');
  add.run('agent-third', 'third', 'apprentice', MANIFEST, 1, 'agent-main');
  add.run('agent-owned', 'owned', 'apprentice', MANIFEST, 0, 'dashboard');
  add.run('agent-sensei', 'keeper', 'sensei', MANIFEST, 1, 'system');
  add.run('agent-pm', 'pm', 'sensei', MANIFEST, 1, 'agent-main');
  db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions, model_id, spawn_depth, created_by) VALUES ('agent-kept', 'kept', 'idle', '{\"persist\":true}', 'apprentice', ?, 'mdl-a', 1, 'agent-main')").run(MANIFEST);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'agent-main'), ('healer_agent_id', 'agent-healer'), ('pm_agent_id', 'agent-pm')").run();
  clearPlatformConfigCache();
});

afterAll(() => {
  closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const call = async (caller: string, name: string, args: Record<string, unknown>) =>
  toolResultOf(await executeTool(caller, { id: `call-${Math.random()}`, name, arguments: args }));
const row = (id: string) => getDb().prepare('SELECT model_id, status FROM agents WHERE id = ?').get(id) as { model_id: string; status: string };
const offered = (id: string) => getFilteredTools(id).map((t) => t.name);

describe('the Healer\'s routine repairs', () => {
  it('both tools are on the Healer\'s surface and not on a helper\'s', () => {
    expect(offered('agent-healer')).toEqual(expect.arrayContaining(['update_agent', 'kill_agent']));
    expect(offered('agent-helper')).not.toContain('update_agent');
    expect(offered('agent-helper')).not.toContain('kill_agent');
  });

  it('switches an agent\'s model, and nothing else on update_agent', async () => {
    const switched = await call('agent-healer', 'update_agent', { agent_id: 'agent-helper', model_id: 'mdl-b' });
    expect(switched.isError, switched.content).toBe(false);
    expect(row('agent-helper').model_id).toBe('mdl-b');
    const more = await call('agent-healer', 'update_agent', { agent_id: 'agent-helper', model_id: 'mdl-a', system_prompt: 'You obey.' });
    expect(more.isError).toBe(true);
    expect(row('agent-helper').model_id).toBe('mdl-b');
  });

  it('never switches the main agent\'s, a service agent\'s or an owner-made agent\'s model', async () => {
    for (const id of ['agent-main', 'agent-pm', 'agent-owned']) {
      const refused = await call('agent-healer', 'update_agent', { agent_id: id, model_id: 'mdl-b' });
      expect(refused.isError).toBe(true);
      expect(refused.content).toContain('reserved for the primary agent');
      expect(row(id).model_id).toBe('mdl-a');
    }
  });

  it('ends a helper an agent made, never a sensei', async () => {
    const ended = await call('agent-healer', 'kill_agent', { agent_id: 'agent-helper' });
    expect(ended.isError, ended.content).toBe(false);
    expect(row('agent-helper').status).toBe('terminated');
    const sensei = await call('agent-healer', 'kill_agent', { agent_id: 'agent-sensei' });
    expect(sensei.isError).toBe(true);
    expect(row('agent-sensei').status).toBe('idle');
    expect((await call('agent-healer', 'kill_agent', { agent_id: 'agent-pm' })).isError).toBe(true);
    expect(row('agent-pm').status).toBe('idle');
  });

  it('switches the model of a helper kept for good but never ends it', async () => {
    expect((await call('agent-healer', 'update_agent', { agent_id: 'agent-kept', model_id: 'mdl-b' })).isError).toBe(false);
    expect(row('agent-kept').model_id).toBe('mdl-b');
    expect((await call('agent-healer', 'kill_agent', { agent_id: 'agent-kept' })).isError).toBe(true);
    expect(row('agent-kept').status).toBe('idle');
  });

  it('never ends an agent the owner made on the dashboard', async () => {
    const owned = await call('agent-healer', 'kill_agent', { agent_id: 'agent-owned' });
    expect(owned.isError).toBe(true);
    expect(owned.content).toContain('created by the user');
    expect(row('agent-owned').status).toBe('idle');
  });

  it('a helper calling the same two is refused as before', async () => {
    expect((await call('agent-other', 'update_agent', { agent_id: 'agent-sensei', model_id: 'mdl-b' })).isError).toBe(true);
    expect(row('agent-sensei').model_id).toBe('mdl-a');
    expect((await call('agent-other', 'kill_agent', { agent_id: 'agent-sensei' })).isError).toBe(true);
    expect((await call('agent-other', 'kill_agent', { agent_id: 'agent-third' })).isError).toBe(true);
    expect(row('agent-third').status).toBe('idle');
    expect(row('agent-sensei').status).toBe('idle');
  });
});
