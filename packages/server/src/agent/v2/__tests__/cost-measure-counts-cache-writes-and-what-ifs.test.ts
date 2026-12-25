// The cost report counts what was written to the cache as input the cache did not serve, and a what-if
// cache price alone reprices the daily figure.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../scripts/cost-measure.mjs');
const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'cost-writes-'));
const file = path.join(dir, 'dojo.db');
beforeAll(() => {
  const db = new Database(file);
  db.exec(`create table cost_records(created_at text, latency_ms int, input_tokens int, cache_creation_tokens int, cache_read_tokens int, output_tokens int,
      cost_usd real, call_purpose text, request_type text, estimated_input_tokens int, estimator_chars_per_token real, model_id text, agent_id text);
    create table models(id text, api_model_id text, input_cost_per_m real, output_cost_per_m real);
    create table messages(agent_id text, role text, content text, created_at int)`);
  db.prepare(`insert into cost_records(created_at, input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens, cost_usd, call_purpose, agent_id)
    values (datetime('now'), 100, 900, 0, 10, 0.5, 'agent_turn', 'a')`).run();
  db.close();
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function report(...args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, '--db', file, '--agent', 'a', '--receipts', dir, '--json', ...args], { encoding: 'utf-8', timeout: 30_000 });
  return JSON.parse(r.stdout) as { days: { tokens: number }[]; repriced: boolean };
}

describe('cost-measure.mjs', () => {
  it('counts the tokens written to the cache as input', () => {
    expect(report().days[0].tokens).toBe(1000);
  });

  it('takes a cache price alone as a what-if', () => {
    expect(report().repriced).toBe(false);
    expect(report('--hit-factor', '0').repriced).toBe(true);
  });
});
