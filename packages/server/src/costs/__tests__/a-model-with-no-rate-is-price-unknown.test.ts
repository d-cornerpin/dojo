// A model whose applicable rate is NULL (not an explicit 0) has an unknown price, the same in code and in SQL.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'price-unknown-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { modelPriceUnknown, priceUnknownSql } = await import('../tracker.js');

beforeAll(() => {
  migrations.runMigrations();
  connection.getDb().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('prov', 'Provider', 'openai', 'api_key')").run();
});
afterAll(() => { connection.closeDb(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

let n = 0;
/** Both answers for one models row: the function over the row read back, and the SQL fragment as 0/1. */
function answers(cols: Record<string, string | number | null>): [boolean, boolean] {
  const db = connection.getDb();
  const id = `model-${++n}`;
  const names = Object.keys(cols);
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id${names.map((c) => `, ${c}`).join('')}) VALUES (?, 'prov', ?, ?${names.map(() => ', ?').join('')})`)
    .run(id, id, id, ...Object.values(cols));
  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
  const sql = db.prepare(`SELECT ${priceUnknownSql('m')} AS u FROM models m WHERE m.id = ?`).get(id) as { u: number };
  return [modelPriceUnknown(row), sql.u === 1];
}

describe('a model with no rate is price unknown', () => {
  it.each([
    ['token, both prices set', { input_cost_per_m: 3, output_cost_per_m: 15 }, false],
    ['token, input price NULL', { input_cost_per_m: null, output_cost_per_m: 15 }, true],
    ['token, both prices explicit 0', { input_cost_per_m: 0, output_cost_per_m: 0 }, false],
    ['second, no cost_per_unit', { pricing_unit: 'second', cost_per_unit: null }, true],
    ['second, cost_per_unit 0.01', { pricing_unit: 'second', cost_per_unit: 0.01 }, false],
    ['megapixel, only cost_per_megapixel', { pricing_unit: 'megapixel', cost_per_megapixel: 0.04 }, false],
    ['item, token prices set but no cost_per_unit', { pricing_unit: 'item', input_cost_per_m: 3, output_cost_per_m: 15, cost_per_unit: null }, true],
  ] as const)('%s', (_name, cols, unknown) => {
    expect(answers(cols)).toEqual([unknown, unknown]);
  });
});
