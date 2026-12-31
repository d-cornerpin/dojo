// A server left running takes a price the public list changed, once a day and not only at its start.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
}));

import { runMigrations } from '../../db/migrations.js';
import { startDailyWork } from '../daily-work.js';

const DAY_MS = 24 * 60 * 60 * 1000;
let listPrice = 0.000003;

function inputPrice(): number {
  return (mockDb.current!.prepare("SELECT input_cost_per_m FROM models WHERE id = 'm'").get() as { input_cost_per_m: number }).input_cost_per_m;
}

beforeEach(() => {
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
  db.exec(`
    INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
    VALUES ('p', 'p', 'anthropic', 'api_key', 1, datetime('now'), datetime('now'));
    INSERT INTO models (id, provider_id, name, api_model_id, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m', 'p', 'm', 'claude-test', 200000, 8192, 1, datetime('now'), datetime('now'));
  `);
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ 'claude-test': { input_cost_per_token: listPrice, litellm_provider: 'anthropic' } }),
  })));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
});

describe('model prices are refreshed every day', () => {
  it('takes the list price at the start and a changed one a day later', async () => {
    startDailyWork();
    await vi.advanceTimersByTimeAsync(0);
    expect(inputPrice()).toBeCloseTo(3, 9);

    listPrice = 0.000004;
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(inputPrice()).toBeCloseTo(4, 9);
  });
});
