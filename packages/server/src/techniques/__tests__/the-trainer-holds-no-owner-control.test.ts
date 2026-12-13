// The Trainer never holds an owner-only control or a way to message people: the tool surface strips the one
// owner-only list for every helper, so the Trainer's own deny list does not repeat it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../agent/primary-ready.js', () => ({ primaryReady: () => true }));

import { runMigrations } from '../../db/migrations.js';
import { ensureTrainerAgentRunning } from '../trainer-agent.js';
import { getTrainerAgentId, getPrimaryAgentId } from '../../config/platform.js';
import { getFilteredTools } from '../../agent/tools/surface.js';
import { PRIMARY_ONLY_TOOLS } from '../../agent/tools/gates.js';
import { SEND_TO_PEOPLE } from '../../agent/sensei-policy.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  const db = mockDb.current;
  db.prepare("INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('cloud', 'Cloud', 'anthropic', 'api_key', 1)").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES ('m-big', 'cloud', 'm-big', 'm-big', '["chat","tools"]', 128000, 1)`).run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('setup_completed', 'true')").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'Main', 'm-big', 'idle', '{}')").run(getPrimaryAgentId());
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the Trainer holds no owner control', () => {
  it('no owner-only control and no way to message people is on its tool surface', () => {
    ensureTrainerAgentRunning();
    const surface = new Set(getFilteredTools(getTrainerAgentId()).map((t) => t.name));
    expect(surface.size).toBeGreaterThan(0);
    for (const name of [...PRIMARY_ONLY_TOOLS, ...SEND_TO_PEOPLE]) expect(surface.has(name), `${name} is off the surface`).toBe(false);
  });
});
