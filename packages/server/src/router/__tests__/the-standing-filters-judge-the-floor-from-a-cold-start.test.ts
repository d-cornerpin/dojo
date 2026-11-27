// The standing filters are the first router module a process loads: a model past the 32K floor still
// passes for an agent turn, and only the one under it is turned away as too small.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));

import { runMigrations } from '../../db/migrations.js';
import { standingSkip } from '../standing-filters.js';
import { getTierModels } from '../tier-chain.js';

const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('prov', 'P', 'anthropic', 'agent-sdk', 1)`).run();
  const model = db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
    VALUES (?, 'prov', ?, ?, '["text","tools"]', ?, 4096, 1)`);
  model.run('m-small', 'Small', 'small', 8_192);
  model.run('m-big', 'Big', 'big', 200_000);
  for (const [id, p] of [['m-small', 0], ['m-big', 1]] as const) {
    db().prepare(`INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('light', ?, ?)`).run(id, p);
  }
  db().prepare(`INSERT INTO agents (id, name, model_id, status, config) VALUES ('a-auto', 'Desk', 'auto', 'idle', '{}')`).run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the standing filters judge the floor from a cold start', () => {
  it('turns away only the model under 32K', () => {
    expect(getTierModels('light').map((m) => standingSkip(m, ['tools']))).toEqual(['too_small', null]);
  });
});
