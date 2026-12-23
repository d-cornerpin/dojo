// A helper given a folder lists that folder itself, however the path is spelled, and nothing above
// or beside it. Driven through executeTool.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../services/resource-monitor.js', () => ({ canSpawnAgent: () => ({ allowed: true }) }));

const MAIN = 'agent-main';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'helper-list-'));
vi.stubEnv('DOJO_HOME', home);
vi.stubEnv('HOME', home);
const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const platform = await import('../../../config/platform.js');
const { executeTool, toolResultOf, toolWasBlocked } = await import('../index.js');
const { artifactDirFor, artifactPathFor, getAgentPermissions } = await import('../../manifest.js');
const { manifestFingerprint } = await import('../../brokers/grants.js');

const trip = path.join(home, 'projects', 'trip');
let helper = '';

async function spawn(name: string, file_read: string[], more: object = {}): Promise<string> {
  const spawned = toolResultOf(await call(MAIN, 'spawn_agent', {
    name, system_prompt: 'Plan the trip.', timeout_minutes: 10, auto_start: false, permissions: { file_read }, ...more,
  }));
  expect(spawned.isError, spawned.content).toBeFalsy();
  return /Agent ID: (\S+)/.exec(spawned.content)![1]!;
}

const rows = (agent: string) =>
  connection.getDb().prepare('SELECT pattern FROM grant_rule WHERE agent_id = ? AND effect_kind = ?').pluck().all(agent, 'fs_read');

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
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
  fs.mkdirSync(trip, { recursive: true });
  fs.writeFileSync(path.join(trip, 'packing.txt'), 'tent, stove');
  fs.mkdirSync(path.join(home, 'projects', 'taxes'));
  fs.writeFileSync(path.join(home, 'projects', 'notes.txt'), 'private');

  helper = await spawn('Planner', ['~/projects/trip/**']);
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a helper given a folder lists it', () => {
  it.each([trip, `${trip}/`, '~/projects/trip'])('lists %s', async (spelling) => {
    const listed = await call(helper, 'file_list', { path: spelling });
    expect(toolWasBlocked(listed), toolResultOf(listed).content).toBe(false);
    expect(toolResultOf(listed).content).toContain('packing.txt');
  });

  it.each([path.join(home, 'projects'), path.join(home, 'projects', 'taxes'), `${trip}-old`])('is refused %s', async (folder) => {
    expect(toolWasBlocked(await call(helper, 'file_list', { path: folder }))).toBe(true);
  });

  it('publishes its own uploads folder', async () => {
    const publisher = await spawn('Publisher', ['~/projects/trip/**'], { grants: { tools: { categories: ['Communication'] } } });
    fs.mkdirSync(artifactDirFor(publisher), { recursive: true });
    fs.writeFileSync(path.join(artifactDirFor(publisher), 'index.html'), '<p>itinerary</p>');
    const shared = await call(publisher, 'share_publicly', { source_path: artifactDirFor(publisher) });
    expect(toolWasBlocked(shared), toolResultOf(shared).content).toBe(false);
    const out = path.join(home, '.dojo', 'out');
    const pages = fs.readdirSync(out).map((slug) => fs.readFileSync(path.join(out, slug, 'index.html'), 'utf8'));
    expect(pages).toEqual(['<p>itinerary</p>']);
  });

  it('lists a given folder it may not publish', async () => {
    const lister = await spawn('Lister', ['~/projects/trip/**'], { grants: { tools: { categories: ['Communication'] } } });
    expect(toolWasBlocked(await call(lister, 'file_list', { path: trip }))).toBe(false);
    expect(toolWasBlocked(await call(lister, 'share_publicly', { source_path: trip }))).toBe(true);
  });

  it('lists it as a saved helper whose stored rows are already current', async () => {
    const saved = 'saved-helper';
    const db = connection.getDb();
    const list = ['~/projects/trip/**', artifactPathFor(saved), artifactDirFor(saved)];
    db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification, permissions) VALUES (?, 'Saved', 'm', 'idle', '{}', 'sensei', ?)")
      .run(saved, JSON.stringify({ file_read: list }));
    const add = db.prepare("INSERT INTO grant_rule (agent_id, effect_kind, mode, pattern, source, manifest_fingerprint) VALUES (?, 'fs_read', 'allow', ?, 'manifest', ?)");
    for (const pattern of list) add.run(saved, pattern, manifestFingerprint(getAgentPermissions(saved)));

    expect(toolWasBlocked(await call(saved, 'file_list', { path: trip }))).toBe(false);
  });

  it('lists a folder named both with and without /**, and its rows are stored', async () => {
    const both = await spawn('Both', ['~/projects/trip', '~/projects/trip/**']);
    expect(toolWasBlocked(await call(both, 'file_list', { path: trip }))).toBe(false);
    expect(rows(both)).toEqual(expect.arrayContaining(['~/projects/trip', '~/projects/trip/**']));
  });

  it('given every project folder, cannot read a file beside them', async () => {
    const all = await spawn('All', ['~/projects/*/**']);
    expect(toolWasBlocked(await call(all, 'file_read', { path: path.join(home, 'projects', 'notes.txt') }))).toBe(true);
  });
});
