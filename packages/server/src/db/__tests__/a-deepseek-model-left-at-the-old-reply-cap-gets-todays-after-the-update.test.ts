// A DeepSeek model a box saved with the old everyday reply cap (384,000) gets today's (32,000) after the update; a cap
// the owner changed, and the same model name served by another provider, keep theirs; a second run changes nothing.
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('../connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { runMigrations, migrationFileNames } from '../migrations.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { boxBefore901, upgrade } from './helpers/a-box-before-901.js';

const STEP = migrationFileNames().find((f) => f.includes('old_rows_take_todays_shape'))!;
const cap = (id: string): number =>
  (doneDb().prepare('SELECT max_output_tokens AS n FROM models WHERE id = ?').get(id) as { n: number }).n;

beforeAll(() => {
  boxBefore901();
  const db = doneDb();
  const provider = db.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES (?, ?, 'openai-compatible', ?, 'api_key')");
  provider.run('p-deepseek', 'DeepSeek', 'https://api.deepseek.com');
  provider.run('p-router', 'Router', 'https://router.example.com/api/v1');
  provider.run('p-local', 'Local', 'http://local.example.com:8080/v1');
  const model = db.prepare('INSERT INTO models (id, provider_id, name, api_model_id, max_output_tokens) VALUES (?, ?, ?, ?, ?)');
  model.run('m-flash-old', 'p-deepseek', 'DeepSeek V4 Flash', 'deepseek-v4-flash', 384_000);
  model.run('m-pro-old', 'p-deepseek', 'DeepSeek V4 Pro', 'deepseek-v4-pro', 384_000);
  model.run('m-flash-owner', 'p-deepseek', 'DeepSeek V4 Flash (mine)', 'deepseek-v4-flash', 64_000);
  model.run('m-router', 'p-router', 'DeepSeek V4 Flash', 'deepseek/deepseek-v4-flash', 384_000);
  model.run('m-local', 'p-local', 'DeepSeek V4 Flash', 'deepseek-v4-flash', 384_000);
  db.prepare('DELETE FROM _migrations WHERE name = ?').run(STEP);
  upgrade();
});

describe('a DeepSeek model left at the old reply cap gets todays after the update', () => {
  it('both DeepSeek models still at the old default get the current one', () => {
    expect(cap('m-flash-old')).toBe(32_000);
    expect(cap('m-pro-old')).toBe(32_000);
  });

  it("a cap the owner changed and another provider's copy of the model are left alone", () => {
    expect(cap('m-flash-owner')).toBe(64_000);
    expect(cap('m-router')).toBe(384_000);
    expect(cap('m-local')).toBe(384_000);
  });

  it('a second run changes nothing', () => {
    doneDb().prepare("UPDATE models SET updated_at = '2020-01-01 00:00:00' WHERE id LIKE 'm-%'").run();
    doneDb().prepare('DELETE FROM _migrations WHERE name = ?').run(STEP);
    runMigrations();
    expect(doneDb().prepare("SELECT COUNT(*) AS c FROM models WHERE id LIKE 'm-%' AND updated_at <> '2020-01-01 00:00:00'").get()).toEqual({ c: 0 });
  });
});
