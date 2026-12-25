// The cost report read beside a running server counts the calls still in the write-ahead file.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../scripts/cost-measure.mjs');
const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'cost-wal-'));
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('cost-measure.mjs on a database a server holds open', () => {
  it('reports the calls that are only in the write-ahead file', () => {
    const file = path.join(dir, 'dojo.db');
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.pragma('wal_autocheckpoint = 0');
    db.exec(`create table cost_records(created_at text, latency_ms int, input_tokens int, cache_creation_tokens int, cache_read_tokens int, output_tokens int,
        cost_usd real, call_purpose text, request_type text, estimated_input_tokens int, estimator_chars_per_token real, model_id text, agent_id text);
      create table models(id text, api_model_id text, input_cost_per_m real, output_cost_per_m real);
      create table messages(agent_id text, role text, content text, created_at int)`);
    db.prepare(`insert into cost_records(created_at, input_tokens, cache_read_tokens, output_tokens, cost_usd, call_purpose, agent_id)
      values (datetime('now'), 100, 0, 10, 0.5, 'agent_turn', 'a')`).run();
    const r = spawnSync(process.execPath, [SCRIPT, '--db', file, '--agent', 'a', '--receipts', dir, '--json'], { encoding: 'utf-8', timeout: 30_000 });
    db.close();
    expect(r.stderr).toBe('');
    expect((JSON.parse(r.stdout) as { days: unknown[] }).days).toHaveLength(1);
  });
});
