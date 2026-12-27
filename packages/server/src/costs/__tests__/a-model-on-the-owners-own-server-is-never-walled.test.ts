// At the daily limit a model that costs nothing keeps its calls: an explicit 0 price, or a server on the owner's
// own network with no price set. It also stands in for a paid model the limit stops.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/imessage-bridge.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  sendAlert: vi.fn(async () => undefined),
}));

import { runMigrations } from '../../db/migrations.js';
import { walledBudgetCheck } from '../../agent/model.js';
import { invalidateDailySpendCache } from '../spend.js';
import { freeFallbackDown } from '../../agent/v2/steps/call-llm/free-fallback-down.js';
import { FREE_FALLBACK_DOWN_CODE } from '../../agent/v2/honest-stop-lock.js';

const model = (id: string, provider: string, price: number | null): void => {
  mockDb.current!.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, input_cost_per_m, output_cost_per_m, is_enabled)
    VALUES (?, ?, ?, ?, '["tools"]', 65536, ?, ?, 1)`).run(id, provider, id, id, price, price);
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(`
    INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('home', 'Home', 'openai-compatible', 'http://192.168.1.20:1234/v1', 'none');
    INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('away', 'Away', 'openai-compatible', 'https://api.example.com/v1', 'api_key');
    INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd, created_at)
      VALUES ('cr-1', 'a1', 'x', 'away', 0, 0, 30, datetime('now'));
  `);
  invalidateDailySpendCache();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('at the daily limit', () => {
  it('a blank price at home and a 0 price anywhere are not walled', () => {
    model('home-blank', 'home', null);
    model('away-zero', 'away', 0);
    expect(walledBudgetCheck('a1', 'home-blank')).toBeNull();
    expect(walledBudgetCheck('a1', 'away-zero')).toBeNull();
  });

  it('a blank price away, a priced model at home and a per-picture model stay walled', () => {
    model('away-blank', 'away', null);
    model('home-priced', 'home', 1);
    model('pictures', 'away', 0);
    mockDb.current!.prepare("UPDATE models SET pricing_unit = 'item', cost_per_unit = 0.04 WHERE id = 'pictures'").run();
    for (const id of ['away-blank', 'home-priced', 'pictures']) expect(walledBudgetCheck('a1', id)?.allowed).toBe(false);
  });

  it('a blank price at home stands in for a paid model, a blank price away does not', () => {
    model('home-blank', 'home', null);
    model('away-blank', 'away', null);
    model('paid', 'away', 3);
    expect(walledBudgetCheck('a1', 'paid')?.freeModelFallbacks?.map((m) => m.modelId)).toEqual(['home-blank']);
  });

  it('an auto agent whose free model at home failed is told of the limit', () => {
    model('home-blank', 'home', null);
    model('paid', 'away', 3);
    mockDb.current!.exec(`INSERT INTO agents (id, name, model_id, status) VALUES ('a1', 'Desk', 'auto', 'idle');
      INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('standard', 'home-blank', 0), ('standard', 'paid', 1);`);
    const failure = new Error('refused');
    expect(freeFallbackDown(failure, 'a1', 'standard', ['home-blank'])).toMatchObject({ code: FREE_FALLBACK_DOWN_CODE });
    expect(freeFallbackDown(failure, 'a1', 'standard', ['home-blank', 'paid'])).toBe(failure);
  });
});
