// A provider's own billed figure is not worked out from tokens, so the cost log line says `billed`
// for it and `token` for a call whose cost the recorder computed.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const logged: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = [];

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-billed-cost-mode', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({
    info: (message: string, meta?: Record<string, unknown>) => { logged.push({ level: 'info', message, meta }); },
    warn: (message: string, meta?: Record<string, unknown>) => { logged.push({ level: 'warn', message, meta }); },
    error: (message: string, meta?: Record<string, unknown>) => { logged.push({ level: 'error', message, meta }); },
    debug: () => {},
  }),
}));

import { runMigrations } from '../../db/migrations.js';
import { recordCost } from '../tracker.js';

beforeEach(() => {
  logged.length = 0;
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  mockDb.current.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('p', 'P', 'openai-compatible', NULL, 'api_key', 1, datetime('now'), datetime('now'))
  `).run();
  mockDb.current.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, input_cost_per_m, output_cost_per_m,
                       is_enabled, created_at, updated_at)
    VALUES ('m', 'p', 'Model', 'test-model', 3, 15, 1, datetime('now'), datetime('now'))
  `).run();
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
});

/** The `costMode` the "Cost recorded" line carries for one recorded call. */
function costModeOf(params: Parameters<typeof recordCost>[0]): unknown {
  recordCost(params);
  const line = logged.find((l) => l.message.startsWith('Cost recorded'));
  return line?.meta?.costMode;
}

function storedCost(): number {
  return (mockDb.current!.prepare('SELECT cost_usd FROM cost_records ORDER BY rowid DESC LIMIT 1').get() as { cost_usd: number }).cost_usd;
}

const call = { agentId: 'a', modelId: 'm', providerId: 'p', inputTokens: 1000, outputTokens: 500 };

describe('a billed cost is logged as billed', () => {
  it('a call carrying the provider figure logs it with costMode "billed" and stores that figure', () => {
    expect(costModeOf({ ...call, costUsd: 0.04 })).toBe('billed');
    expect(storedCost()).toBe(0.04);
  });

  it('a call with no provider figure on a token-priced model still logs costMode "token"', () => {
    expect(costModeOf(call)).toBe('token');
  });
});
