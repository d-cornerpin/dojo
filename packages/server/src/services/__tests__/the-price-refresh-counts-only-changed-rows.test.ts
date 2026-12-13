// The price refresh counts only the models it really changed: a row taking a new list price is counted,
// a repeat sync of the same list counts nothing, and a row whose price the owner saved is left alone.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-price-refresh-count');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
}));

import { runMigrations } from '../../db/migrations.js';
import { syncLitellmPricing } from '../litellm-pricing-sync.js';

/** Answer the LiteLLM price index with this body on a 200. Fake data only, no wire is touched. */
function answerList(entries: Record<string, unknown>): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(entries) })));
}

const LIST = {
  'claude-test': {
    input_cost_per_token: 0.000003, output_cost_per_token: 0.000015,
    cache_read_input_token_cost: 0.0000003, litellm_provider: 'anthropic',
  },
};

function seedModel(id: string, inputCostPerM: number, outputCostPerM: number, priceSetByOwner = 0): void {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES (?, ?, 'anthropic', NULL, 'api_key', 1, datetime('now'), datetime('now'))
  `).run(id, id);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, context_window, max_output_tokens,
                        input_cost_per_m, output_cost_per_m, price_set_by_owner, is_enabled,
                        created_at, updated_at)
    VALUES (?, ?, 'Anthropic model', 'claude-test', 200000, 8192, ?, ?, ?, 1, datetime('now'), datetime('now'))
  `).run(id, id, inputCostPerM, outputCostPerM, priceSetByOwner);
}

function priceRow(id: string): { input_cost_per_m: number; output_cost_per_m: number; price_set_by_owner: number } {
  return mockDb.current!
    .prepare('SELECT input_cost_per_m, output_cost_per_m, price_set_by_owner FROM models WHERE id = ?')
    .get(id) as { input_cost_per_m: number; output_cost_per_m: number; price_set_by_owner: number };
}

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

describe('the price refresh counts only changed rows', () => {
  it('counts a row the owner never edited that takes the list\'s price', async () => {
    seedModel('fresh', 1, 2);
    answerList(LIST);

    const status = await syncLitellmPricing();

    expect(status.lastUpdatedCount).toBe(1);
    const row = priceRow('fresh');
    expect(row.input_cost_per_m).toBeCloseTo(3, 9);
    expect(row.output_cost_per_m).toBeCloseTo(15, 9);
  });

  it('counts nothing when the same list is synced a second time', async () => {
    seedModel('repeat', 1, 2);
    answerList(LIST);
    await syncLitellmPricing();
    const afterFirst = priceRow('repeat');

    const status = await syncLitellmPricing();

    expect(status.lastUpdatedCount).toBe(0);
    expect(priceRow('repeat')).toEqual(afterFirst);
  });

  it('counts nothing for a row whose price the owner saved', async () => {
    seedModel('owner', 7, 9, 1);
    answerList(LIST);

    const status = await syncLitellmPricing();

    expect(status.lastUpdatedCount).toBe(0);
    expect(priceRow('owner')).toEqual({ input_cost_per_m: 7, output_cost_per_m: 9, price_set_by_owner: 1 });
  });
});
