// A retry after a failed call goes only to a model whose price is not above the failed one's.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

import { selectModel } from '../selector.js';
import { runMigrations } from '../../db/migrations.js';

const AGENT = 'agent-no-climb';

/** A model priced `price` per million tokens in and out (null: unknown), on `tier` when given. */
function model(id: string, price: number | null, tier?: string, provider = 'cloud'): void {
  const db = mockDb.current!;
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities, context_window, input_cost_per_m, output_cost_per_m)
    VALUES (?, ?, ?, ?, 1, '["text"]', 200000, ?, ?)`).run(id, provider, id, id, price, price);
  if (tier) {
    const priority = (db.prepare('SELECT COUNT(*) AS n FROM router_tier_models WHERE tier_id = ?').get(tier) as { n: number }).n;
    db.prepare('INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, ?)').run(tier, id, priority);
  }
}

const retry = (tier: string, failed: string) => selectModel(tier, AGENT, [failed], [], undefined, undefined, failed)?.modelId ?? null;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare(`INSERT INTO agents (id, name, status, created_at) VALUES (?, 'No Climb', 'idle', datetime('now'))`).run(AGENT);
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('cloud', 'Cloud', 'openai', 'api_key')`).run();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('home', 'Home', 'ollama', 'none')`).run();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a failed turn is never retried on a dearer model', () => {
  it('passes over a dearer model on the same tier and takes a cheaper one on the next', () => {
    model('light-a', 1, 'light');
    model('light-dear', 5, 'light');
    model('standard-cheap', 0.5, 'standard');
    expect(retry('light', 'light-a')).toBe('standard-cheap');
  });

  it('takes a model of the same price', () => {
    model('standard-a', 3, 'standard');
    model('standard-b', 3, 'standard');
    expect(retry('standard', 'standard-a')).toBe('standard-b');
  });

  it('a heavy model that is cheaper than the failed standard one is a fair retry', () => {
    model('standard-a', 3, 'standard');
    model('heavy-cheap', 2, 'heavy');
    expect(retry('standard', 'standard-a')).toBe('heavy-cheap');
  });

  it('a failed model on no tier, priced unknown, never climbs to a paid one', () => {
    model('off-tier', null);
    model('standard-paid', 3, 'standard');
    expect(retry('standard', 'off-tier')).toBeNull();
    model('light-free', 0, 'light');
    expect(retry('standard', 'off-tier')).toBe('light-free');
  });

  it('a failed local model counts as free, whatever price it carries', () => {
    model('local-a', 4, 'standard', 'home');
    model('standard-paid', 3, 'standard');
    expect(retry('standard', 'local-a')).toBeNull();
    model('local-b', 9, 'heavy', 'home');
    expect(retry('standard', 'local-a')).toBe('local-b');
  });
});
