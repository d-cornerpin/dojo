// ════════════════════════════════════════════════════════════════════════════════════════
// LOCAL WORK IS PRICED AT THE MOST-USED CLOUD RATE.
//
// `getCostSummary` carries `localWork`: what the tokens the free models handled would have cost
// at list price on the paid model used most in the period (the one with the most calls whose row
// carries both rates). A paid model with a NULL price is neither local work nor the price model;
// no local tokens or no priced paid model in the period leaves it null; the figure never enters
// `totalSpend`.
// ════════════════════════════════════════════════════════════════════════════════════════
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-local-work-price');

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-local-work-price');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-local-work-price', 'dojo.db'),
  };
});

const { broadcasts } = vi.hoisted(() => ({
  broadcasts: [] as Array<{ type: string; data?: Record<string, unknown> }>,
}));
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: { type: string; data?: Record<string, unknown> }) => { broadcasts.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:child_process')>();
  const record = (): string => '';
  return { ...orig, default: { ...orig, execSync: record, execFileSync: record }, execSync: record, execFileSync: record };
});
vi.mock('../../services/imessage-run.js', async (importOriginal) => {
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    runMessagesProgram: async (): Promise<string> => '',
    wasCutByTheStop: () => false,
  };
});

import { runMigrations } from '../../db/migrations.js';
import { getCostSummary } from '../tracker.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'logs'), { recursive: true });
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  broadcasts.length = 0;
  seed();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

function seed(): void {
  const d = db();
  // A model on the ollama provider costs nothing; the paid models carry their rates per million.
  d.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
             VALUES ('loc', 'Loc', 'ollama', 'none', 1, datetime('now'), datetime('now'))`).run();
  d.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
             VALUES ('cld', 'Cld', 'anthropic', 'api_key', 1, datetime('now'), datetime('now'))`).run();
  const model = (id: string, providerId: string, inM: number | null, outM: number | null) => d.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window,
                        max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled,
                        created_at, updated_at)
    VALUES (?, ?, ?, ?, '["text","tools"]', 65536, 8192, ?, ?, 1, datetime('now'), datetime('now'))
  `).run(id, providerId, id, `${id}-api`, inM, outM);
  model('local1', 'loc', null, null);
  model('cloud1', 'cld', 3.0, 15.0);
  model('cloud2', 'cld', 1.0, 1.0);
}

/** One ledger row, inserted directly so the token counts and cost are exact. */
function row(id: string, modelId: string, input: number, output: number, cost = 0): void {
  const providerId = (db().prepare('SELECT provider_id AS p FROM models WHERE id = ?').get(modelId) as { p: string }).p;
  db().prepare(`
    INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(id, 'a1', modelId, providerId, input, output, cost);
}

describe('local work is priced at the most-used cloud rate', () => {
  it('prices the local tokens at the paid model with the most calls', () => {
    row('c1', 'cloud1', 100, 50);                  // cloud1: the most calls, priced 3 and 15 per M
    row('c2', 'cloud1', 100, 50);
    row('c3', 'cloud2', 100, 50);                  // cloud2: fewer calls
    row('l1', 'local1', 1_000_000, 500_000);       // 1M input + 0.5M output at 3 and 15: 3 + 7.5
    const local = getCostSummary('24h').localWork;
    expect(local?.usd).toBe(10.5);
    expect(local?.priceModelName).toBe('cloud1');
  });

  it('a paid model with NULL prices is neither local work nor the price model', () => {
    db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled,
                                      created_at, updated_at)
                  VALUES ('cloudNull', 'cld', 'cloudNull', 'cloudNull-api', '["text"]', 1,
                          datetime('now'), datetime('now'))`).run();
    row('c1', 'cloudNull', 100, 50);               // the only paid model, and the most-used
    row('c2', 'cloudNull', 100, 50);
    row('c3', 'cloudNull', 100, 50);
    row('l1', 'local1', 1_000_000, 500_000);
    expect(getCostSummary('24h').localWork).toBeNull();
  });

  it('a model priced 0 in and 0 out is never the price model, and its own tokens count as free work', () => {
    db().prepare("UPDATE models SET input_cost_per_m = 0, output_cost_per_m = 0 WHERE id = 'cloud2'").run();
    row('c1', 'cloud1', 100, 50);
    row('c2', 'cloud2', 100, 50);
    row('c3', 'cloud2', 100, 50);
    row('l1', 'local1', 1_000_000, 500_000);
    expect(getCostSummary('24h').localWork).toEqual({ usd: expect.closeTo(10.5021, 6), priceModelName: 'cloud1' });
  });

  it('no paid model in the period leaves the local work null', () => {
    row('l1', 'local1', 1_000_000, 500_000);
    expect(getCostSummary('24h').localWork).toBeNull();
  });

  it('the local figure never enters the total spend', () => {
    row('c1', 'cloud1', 100, 50, 2.5);
    row('l1', 'local1', 1_000_000, 500_000);
    expect(getCostSummary('24h').totalSpend).toBe(2.5);
  });
});
