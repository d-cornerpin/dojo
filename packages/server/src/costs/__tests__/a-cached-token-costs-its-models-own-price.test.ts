// A cached token costs what its own model charges for it, not one fixed multiple of every provider's
// input price. This pins both halves: the storage (the migrated `models` table has the cache price
// columns, a row inserted without naming them reads back the fallback shape, and the list sync writes
// the list's cache read price into the column, leaving an absent one alone) and the charge (a cached
// token costs the model row's own cache price when it has one, else the fallback multiple).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-cached-token-cost', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { syncLitellmPricing } from '../../services/litellm-pricing-sync.js';
import { recordCost } from '../tracker.js';

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
});

function seedAnthropicModel(id: string): void {
  mockDb.current!.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES (?, ?, 'anthropic', NULL, 'api_key', 1, datetime('now'), datetime('now'))
  `).run(id, id);
  mockDb.current!.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, input_cost_per_m, output_cost_per_m,
                       is_enabled, created_at, updated_at)
    VALUES (?, ?, 'Anthropic model', 'claude-test', 3, 15, 1, datetime('now'), datetime('now'))
  `).run(id, id);
}

/** Answer the LiteLLM price index with this body on a 200. Fake data only, no wire is touched. */
function answerList(entries: Record<string, unknown>): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(entries) })));
}

function cacheReadOf(id: string): number | null {
  const row = mockDb.current!.prepare('SELECT cache_read_cost_per_m FROM models WHERE id = ?')
    .get(id) as { cache_read_cost_per_m: number | null };
  return row.cache_read_cost_per_m;
}

/** One model row priced 10 per million input, carrying the case's cache prices; one recordCost of the
 *  case's cached tokens; what the newest cost_records row charged. */
function chargeCachePrices(modelCache: { read: number | null; write: number | null }, cached: { read?: number; write?: number }): number {
  mockDb.current!.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('p', 'P', 'anthropic', NULL, 'api_key', 1, datetime('now'), datetime('now'))
  `).run();
  mockDb.current!.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, input_cost_per_m, output_cost_per_m,
                       cache_read_cost_per_m, cache_write_cost_per_m, is_enabled, created_at, updated_at)
    VALUES ('m', 'p', 'Model', 'claude-test', 10, 30, ?, ?, 1, datetime('now'), datetime('now'))
  `).run(modelCache.read, modelCache.write);
  recordCost({
    agentId: 'a', modelId: 'm', providerId: 'p',
    inputTokens: 0, outputTokens: 0,
    cacheReadTokens: cached.read, cacheCreationTokens: cached.write,
  });
  return (mockDb.current!.prepare('SELECT cost_usd FROM cost_records ORDER BY rowid DESC LIMIT 1').get() as { cost_usd: number }).cost_usd;
}

describe('a cached token costs its model\'s own price', () => {
  it('a row inserted without naming the new columns reads back NULL, NULL and 0', () => {
    mockDb.current!.prepare(`
      INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
      VALUES ('local', 'Local floor model', 'openai-compatible', 'none', 1, datetime('now'), datetime('now'))
    `).run();
    mockDb.current!.prepare(`
      INSERT INTO models (id, provider_id, name, api_model_id, input_cost_per_m, output_cost_per_m,
                         is_enabled, created_at, updated_at)
      VALUES ('m-local', 'local', 'Local floor model', 'local', 3, 15, 1, datetime('now'), datetime('now'))
    `).run();
    const row = mockDb.current!.prepare(
      'SELECT cache_read_cost_per_m, cache_write_cost_per_m, price_set_by_owner FROM models WHERE id = ?',
    ).get('m-local') as { cache_read_cost_per_m: number | null; cache_write_cost_per_m: number | null; price_set_by_owner: number };
    expect(row).toEqual({ cache_read_cost_per_m: null, cache_write_cost_per_m: null, price_set_by_owner: 0 });
  });

  it('a list entry that carries a cache read price fills the column with it times a million', async () => {
    seedAnthropicModel('cache-row');
    answerList({ 'claude-test': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015,
      cache_read_input_token_cost: 0.0000003, litellm_provider: 'anthropic' } });

    await syncLitellmPricing();

    expect(cacheReadOf('cache-row')).toBeCloseTo(0.3, 9);
  });

  it('a list entry without a cache read price leaves the column\'s value untouched', async () => {
    seedAnthropicModel('keep-row');
    mockDb.current!.prepare('UPDATE models SET cache_read_cost_per_m = 0.7 WHERE id = ?').run('keep-row');
    answerList({ 'claude-test': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015, litellm_provider: 'anthropic' } });

    await syncLitellmPricing();

    expect(cacheReadOf('keep-row')).toBe(0.7);
  });

  it('a cached read is charged at the model row\'s own cache read price', () => {
    expect(chargeCachePrices({ read: 2, write: null }, { read: 1_000_000 })).toBeCloseTo(2, 9);
  });

  it('a cached read on a row without a cache price falls back to 0.1x the input price', () => {
    expect(chargeCachePrices({ read: null, write: null }, { read: 1_000_000 })).toBeCloseTo(1, 9);
  });

  it('a cached write is charged at the model row\'s own cache write price', () => {
    expect(chargeCachePrices({ read: null, write: 20 }, { write: 1_000_000 })).toBeCloseTo(20, 9);
  });

  it('a cached write on a row without a cache price falls back to 1.25x the input price', () => {
    expect(chargeCachePrices({ read: null, write: null }, { write: 1_000_000 })).toBeCloseTo(12.5, 9);
  });
});
