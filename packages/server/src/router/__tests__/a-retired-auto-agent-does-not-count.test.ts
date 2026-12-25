// Only a live agent on automatic keeps the router's machinery (and its warm local model) awake.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { routerRouter } from '../../gateway/routes/router.js';
import { isAutoRouterInUse } from '../gating.js';

const agent = (status: string) => mockDb.current!
  .prepare("INSERT INTO agents (id, name, model_id, status) VALUES (?, ?, 'auto', ?)")
  .run(`a-${status}`, `A ${status}`, status);
const shown = async () => ((await (await routerRouter.request('/stats')).json()) as { data: { autoRouterEnabled: boolean } }).data.autoRouterEnabled;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a retired agent on automatic', () => {
  it('neither warms the model nor counts as automatic in use', async () => {
    agent('terminated');
    expect(isAutoRouterInUse()).toBe(false);
    expect(await shown()).toBe(false);
  });

  it('a live one does both', async () => {
    agent('idle');
    expect(isAutoRouterInUse()).toBe(true);
    expect(await shown()).toBe(true);
  });
});
