// A retry after a failed call stays on the tier the failed model ran on or goes cheaper, never dearer.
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

function seed(tiers: Record<string, string[]>): void {
  const db = mockDb.current!;
  db.prepare(`INSERT INTO agents (id, name, status, created_at) VALUES (?, 'No Climb', 'idle', datetime('now'))`).run(AGENT);
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('cloud', 'Cloud', 'openai', 'api_key')`).run();
  for (const [tier, models] of Object.entries(tiers)) {
    models.forEach((id, i) => {
      db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities, context_window, input_cost_per_m, output_cost_per_m)
        VALUES (?, 'cloud', ?, ?, 1, '["text"]', 200000, 0, 0)`).run(id, id, id);
      db.prepare('INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, ?)').run(tier, id, i);
    });
  }
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a failed turn is never retried on a dearer tier', () => {
  it('a failed light model with no other light model has nowhere to go', () => {
    seed({ light: ['light-a'], standard: ['standard-a'], heavy: ['heavy-a'] });
    expect(selectModel('light', AGENT, ['light-a'], [], undefined, undefined, 'light-a')).toBeNull();
  });

  it('a failed standard model goes to light, not heavy', () => {
    seed({ light: ['light-a'], standard: ['standard-a'], heavy: ['heavy-a'] });
    expect(selectModel('standard', AGENT, ['standard-a'], [], undefined, undefined, 'standard-a')?.modelId).toBe('light-a');
  });

  it('a light turn that ran on standard (light empty) retries on standard, never heavy', () => {
    seed({ standard: ['standard-a', 'standard-b'], heavy: ['heavy-a'] });
    expect(selectModel('light', AGENT, undefined, [])?.modelId).toBe('standard-a');
    expect(selectModel('light', AGENT, ['standard-a'], [], undefined, undefined, 'standard-a')?.modelId).toBe('standard-b');
    expect(selectModel('light', AGENT, ['standard-a', 'standard-b'], [], undefined, undefined, 'standard-b')).toBeNull();
  });

  it('a failed heavy model falls to standard', () => {
    seed({ light: ['light-a'], standard: ['standard-a'], heavy: ['heavy-a'] });
    expect(selectModel('heavy', AGENT, ['heavy-a'], [], undefined, undefined, 'heavy-a')?.modelId).toBe('standard-a');
  });
});
