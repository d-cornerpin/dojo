// The general settings save stores an agent name as the rename door writes it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current!,
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { configRouter } from '../config.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  seedPm();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const put = async (key: string, value: string): Promise<number> => (await configRouter.request(`/settings/${key}`, {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value }),
})).status;
const setting = (key: string): string | undefined =>
  (mockDb.current!.prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const seedPm = (): void => {
  mockDb.current!.prepare("INSERT OR REPLACE INTO agents (id, name, status, config, spawn_depth, created_by, created_at, updated_at) VALUES ('aide', 'Aide', 'idle', '{}', 0, 'owner', datetime('now'), datetime('now'))").run();
  mockDb.current!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('pm_agent_id', 'aide')").run();
};

describe('a role agent name', () => {
  it('is refused when blank and trimmed otherwise', async () => {
    expect(await put('pm_agent_name', '  Planner  ')).toBe(200);
    expect(setting('pm_agent_name')).toBe('Planner');
    expect(await put('pm_agent_name', '   ')).toBe(400);
    expect(setting('pm_agent_name')).toBe('Planner');
  });
});
