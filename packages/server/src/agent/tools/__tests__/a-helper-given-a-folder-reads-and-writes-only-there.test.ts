// The main agent gives a helper a folder at spawn: the helper reads and writes there, a path outside
// it and the keys file stay refused, and the spawn result names the folders. An agent that may not
// assign permissions is refused when it passes them. Driven through executeTool.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../services/resource-monitor.js', () => ({ canSpawnAgent: () => ({ allowed: true }) }));

const MAIN = 'agent-main';
const PEER = 'agent-peer';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'helper-folder-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const platform = await import('../../../config/platform.js');
const { executeTool, toolResultOf, toolWasBlocked } = await import('../index.js');

const trip = path.join(home, 'projects', 'trip');
const outside = path.join(home, 'Private', 'salaries.txt');
const keys = path.join(home, '.dojo', 'secrets.yaml');
const folders = { file_read: ['~/projects/trip/**', '~/.dojo/**'], file_write: ['~/projects/trip/**'] };
let helper = '';
let spawnText = '';

const call = (agent: string, name: string, args: Record<string, unknown>) =>
  executeTool(agent, { id: `call-${name}-${Math.random()}`, name, arguments: args });

beforeAll(async () => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('cloud', 'Cloud', 'anthropic', 'api_key', 1)").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES ('m', 'cloud', 'M', 'm', '["chat","tools"]', 128000, 1)`).run();
  const add = db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification, permissions) VALUES (?, ?, 'm', 'idle', '{}', 'sensei', ?)");
  add.run(MAIN, 'main', null);
  add.run(PEER, 'peer', JSON.stringify({ file_read: '*', file_write: '*', exec_allow: [], exec_deny: [], network_domains: 'none', max_processes: 1, can_spawn_agents: true, can_assign_permissions: false, system_control: [] }));
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
  fs.mkdirSync(trip, { recursive: true });
  fs.writeFileSync(path.join(trip, 'packing.txt'), 'tent, stove');
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, 'private');
  fs.mkdirSync(path.dirname(keys), { recursive: true });
  fs.writeFileSync(keys, 'anthropic_api_key: FAKE-KEY-VALUE');

  const spawned = toolResultOf(await call(MAIN, 'spawn_agent', {
    name: 'Planner', system_prompt: 'Plan the trip.', timeout_minutes: 10, auto_start: false, permissions: folders,
  }));
  expect(spawned.isError, spawned.content).toBeFalsy();
  spawnText = spawned.content;
  helper = /Agent ID: (\S+)/.exec(spawnText)![1]!;
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a helper given a folder reads and writes only there', () => {
  it('reads and writes inside the folder', async () => {
    const read = await call(helper, 'file_read', { path: path.join(trip, 'packing.txt') });
    expect(toolWasBlocked(read)).toBe(false);
    expect(toolResultOf(read).content).toContain('tent, stove');
    expect(toolWasBlocked(await call(helper, 'file_write', { path: path.join(trip, 'plan.md'), content: 'Saturday' }))).toBe(false);
    expect(fs.readFileSync(path.join(trip, 'plan.md'), 'utf8')).toBe('Saturday');
  });

  it('is refused outside the folder, and the keys file stays refused inside a granted one', async () => {
    expect(toolWasBlocked(await call(helper, 'file_read', { path: outside }))).toBe(true);
    expect(toolWasBlocked(await call(helper, 'file_write', { path: path.join(home, 'Private', 'x.md'), content: 'x' }))).toBe(true);
    const secret = await call(helper, 'file_read', { path: keys });
    expect(toolWasBlocked(secret)).toBe(true);
    expect(toolResultOf(secret).content).not.toContain('FAKE-KEY-VALUE');
  });

  it('the spawn result names the folders', () => {
    expect(spawnText).toMatch(/files: read ~\/projects\/trip\/\*\*, ~\/\.dojo\/\*\*.*; write ~\/projects\/trip\/\*\*/);
  });

  it('an agent that may not assign permissions is refused when it passes them', async () => {
    const r = toolResultOf(await call(PEER, 'spawn_agent', {
      name: 'Other', system_prompt: 'Help.', timeout_minutes: 10, auto_start: false, permissions: folders,
    }));
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/cannot assign permissions/);
  });
});
