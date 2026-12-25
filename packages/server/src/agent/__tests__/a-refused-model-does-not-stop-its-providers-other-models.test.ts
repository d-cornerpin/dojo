// A model the account may not use (403) is passed over alone and named on the card; its provider's other models go on.
// A provider that is out of money is passed over whole, but is still called when nothing else is left,
// not while another model only waits for a rate limit or the spending limit.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
const frames = vi.hoisted(() => ({ list: [] as Array<{ error?: string }> }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: { error?: string }) => { frames.list.push(f); }, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { selectModel } from '../../router/selector.js';
import { clearRateLimits, updateRateLimits } from '../../router/rate-limits.js';
import { recordProviderSuccess } from '../../gateway/routes/services.js';
import { __resetBreakersForTests } from '../../providers/billing-breaker.js';
import { settleFailedCall } from '../failed-call.js';

const model = (id: string, provider: string, priority: number): void => {
  mockDb.current!.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities, context_window) VALUES (?, ?, ?, ?, 1, '["text","tools"]', 200000)`).run(id, provider, `Name of ${id}`, id);
  mockDb.current!.prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('standard', ?, ?)").run(id, priority);
};
const fail = (message: string, modelId = 'locked'): void => settleFailedCall('Model call', message, {}, { providerId: 'one', agentId: 'a', modelId });
const pick = (failed?: string): string | undefined => selectModel('standard', 'a', failed ? [failed] : [], [], undefined, undefined, failed)?.modelId;

beforeEach(() => {
  __resetBreakersForTests();
  clearRateLimits();
  frames.list.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  for (const p of ['one', 'two']) mockDb.current.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES (?, ?, 'openai', 'api_key')").run(p, p);
  model('locked', 'one', 0);
  model('open', 'one', 1);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('two refusals for good', () => {
  it('of access to one model stop that model alone, by name, until it answers', () => {
    fail('403 Forbidden');
    recordProviderSuccess('one', { modelId: 'open' });
    fail('403 Forbidden');
    expect(pick()).toBe('open');
    expect(frames.list.map((f) => f.error)).toEqual([expect.stringContaining('refused access to the model "Name of locked"')]);
    recordProviderSuccess('one', { modelId: 'locked' });
    expect(pick()).toBe('locked');
  });

  it('for want of money pass the provider over while another has a model', () => {
    model('elsewhere', 'two', 2);
    fail('402 Payment Required');
    fail('402 Payment Required');
    expect(pick()).toBe('elsewhere');
  });

  it('leave the only provider to be called once a turn, not again by the retry', () => {
    fail('402 Payment Required');
    fail('402 Payment Required');
    expect(pick()).toBe('locked');
    expect(pick('locked')).toBeUndefined();
  });

  it.each([
    ['rate-limited', () => updateRateLimits('elsewhere', { 'x-ratelimit-remaining-requests': '0', 'retry-after': '60' })],
    ['over the spending limit', () => {
      mockDb.current!.prepare("UPDATE models SET input_cost_per_m = 1000000 WHERE id = 'elsewhere'").run();
      mockDb.current!.prepare("INSERT OR REPLACE INTO budgets (id, scope, period, limit_usd) VALUES ('global_daily', 'global', 'daily', 1)").run();
    }],
  ])('leave the request waiting for a working model that is only %s', (_why, hold) => {
    model('elsewhere', 'two', 2);
    fail('402 Payment Required');
    fail('402 Payment Required');
    hold();
    expect(pick()).toBeUndefined();
  });
});
