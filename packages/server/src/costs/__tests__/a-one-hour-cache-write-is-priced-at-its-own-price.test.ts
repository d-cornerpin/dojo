// The part of a written cache that a provider keeps for an hour costs more than the five-minute part.
// This pins the split in recordCost: the one-hour part is charged at the model row's
// cache_write_1h_cost_per_m when it has one, else at twice the input price; the rest of the
// written tokens are always charged at the five-minute write price.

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-one-hour-cache-write', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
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

/** One model row priced 10 per million input, `fiveMinPrice` per million five-minute cache write, carrying
 *  this row's one-hour write price (a null price means the row has none); one recordCost of 1M written
 *  cache tokens of which `oneHour` are written for an hour; what the newest cost_records row charged. */
function chargeOneHourWrite(oneHourPrice: number | null, oneHour: number | undefined, fiveMinPrice: number | null = 12): number {
  mockDb.current!.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('p', 'P', 'anthropic', NULL, 'api_key', 1, datetime('now'), datetime('now'))
  `).run();
  mockDb.current!.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, input_cost_per_m, output_cost_per_m,
                       cache_write_cost_per_m, cache_write_1h_cost_per_m, is_enabled, created_at, updated_at)
    VALUES ('m', 'p', 'Model', 'claude-test', 10, 30, ?, ?, 1, datetime('now'), datetime('now'))
  `).run(fiveMinPrice, oneHourPrice);
  recordCost({
    agentId: 'a', modelId: 'm', providerId: 'p',
    inputTokens: 0, outputTokens: 0,
    cacheCreationTokens: 1_000_000, cacheCreation1hTokens: oneHour,
  });
  return (mockDb.current!.prepare('SELECT cost_usd FROM cost_records ORDER BY rowid DESC LIMIT 1').get() as { cost_usd: number }).cost_usd;
}

describe('a one-hour cache write is priced at its own price', () => {
  it('the one-hour part is charged at the row\'s one-hour price and the rest at the five-minute price', () => {
    expect(chargeOneHourWrite(17, 400_000)).toBeCloseTo(0.4 * 17 + 0.6 * 12, 9);
  });

  it('a row without a one-hour price charges the one-hour part at twice the input price', () => {
    expect(chargeOneHourWrite(null, 400_000)).toBeCloseTo(0.4 * 20 + 0.6 * 12, 9);
  });

  it('a row without any cache price charges the one-hour part at 2x and the rest at 1.25x the input price', () => {
    expect(chargeOneHourWrite(null, 400_000, null)).toBeCloseTo(0.4 * 20 + 0.6 * 12.5, 9);
  });

  it('a call that names no one-hour part charges every written token at the five-minute price', () => {
    expect(chargeOneHourWrite(20, undefined)).toBeCloseTo(12, 9);
  });
});
