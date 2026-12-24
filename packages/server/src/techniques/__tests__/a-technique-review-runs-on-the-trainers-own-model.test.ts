// The review before a technique is shared runs on the model the Trainer runs on: on Auto the router's pick, and
// with no usable model the plain README is written and nothing is called. Driven through the export route.

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import unzipper from 'unzipper';

const mockDb = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
vi.mock('../../agent/model.js', () => ({ callModel: vi.fn(async () => ({ content: '<README>\nREVIEWED\n</README>' })) }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'technique-review-'));
vi.stubEnv('DOJO_HOME', home);
const { runMigrations } = await import('../../db/migrations.js');
const { createTechnique } = await import('../store.js');
const { techniquesRouter } = await import('../../gateway/routes/techniques.js');
const { callModel } = await import('../../agent/model.js');

const db = (): Database.Database => mockDb.current as Database.Database;
let technique = '';

beforeAll(() => {
  mockDb.current = new Database(path.join(home, 'engine.db'));
  runMigrations();
  db().prepare(`INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('local', 'Local', 'openai-compatible', 'http://127.0.0.1:1/v1', 'none', 1, datetime('now'), datetime('now'))`).run();
  for (const id of ['mains', 'trainers', 'routed']) {
    db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window,
      max_output_tokens, is_enabled, created_at, updated_at)
      VALUES (?, 'local', ?, ?, '["text","tools"]', 128000, 4096, 1, datetime('now'), datetime('now'))`).run(id, id, id);
  }
  // The Dojo's small writer is on every Dojo.
  db().prepare(`INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('ollama', 'Ollama', 'ollama', 'http://localhost:11434', 'none', 1, datetime('now'), datetime('now'))`).run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window,
    max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('writer', 'ollama', 'Writer', 'qwen3.5:4b', '["text"]', 32000, 4096, 1, datetime('now'), datetime('now'))`).run();
  db().prepare("DELETE FROM router_tier_models").run();
  db().prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('standard', 'routed', 0)").run();
  for (const [k, v] of [['primary_agent_id', 'main'], ['trainer_agent_id', 'trainer']]) {
    db().prepare("INSERT OR REPLACE INTO config (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(k, v);
  }
  for (const [id, model] of [['main', 'mains'], ['trainer', 'trainers']]) {
    db().prepare(`INSERT INTO agents (id, name, model_id, status, config, spawn_depth, created_by, created_at, updated_at)
      VALUES (?, ?, ?, 'idle', '{}', 0, 'owner', datetime('now'), datetime('now'))`).run(id, id, model);
  }
  technique = createTechnique({
    name: 'shared', displayName: 'Shared', description: 'd', instructions: '# T\nDo it.\n', validateReferences: false,
  } as never).id;
});
afterAll(() => {
  db().close();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => vi.mocked(callModel).mockClear());

const exported = async (trainerModel: string): Promise<{ readme: string; dialled: string[] }> => {
  db().prepare("UPDATE agents SET model_id = ? WHERE id = 'trainer'").run(trainerModel);
  const res = await techniquesRouter.request(`/${technique}/export`, { method: 'POST' });
  const zip = await unzipper.Open.buffer(Buffer.from(await res.arrayBuffer()));
  const readme = (await zip.files.find((f) => f.path.endsWith('README.md'))!.buffer()).toString('utf-8');
  return { readme, dialled: vi.mocked(callModel).mock.calls.map(([p]) => p.modelId) };
};

describe('the review of a shared technique', () => {
  it.each([
    ['on its own model, not the main agent\'s', 'trainers', 'trainers'],
    ['on Auto, on the router\'s pick', 'auto', 'routed'],
  ])('runs for a Trainer %s', async (_how, model, dialled) => {
    expect(await exported(model)).toEqual({ readme: 'REVIEWED', dialled: [dialled] });
  });

  it('runs on the small writer when that is the model the Trainer chose', async () => {
    expect(await exported('writer')).toEqual({ readme: 'REVIEWED', dialled: ['writer'] });
  });

  it.each([
    ['its own model is switched off', 'trainers', "UPDATE models SET is_enabled = 0 WHERE id = 'trainers'"],
    ['Auto has no standard pick', 'auto', 'DELETE FROM router_tier_models'],
  ])('is left out, with the plain README, when %s', async (_why, model, breaks) => {
    db().prepare(breaks).run();
    const { readme, dialled } = await exported(model);
    expect(dialled).toEqual([]);
    expect(readme).toContain('This is a Dojo technique package.');
  });
});
