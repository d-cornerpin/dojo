// A grant written as a list that holds '*' means every one, and only a holder of every one may give it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }),
}));

import { runMigrations } from '../../../db/migrations.js';
import * as platform from '../../../config/platform.js';
import { agentsHandlers } from '../../tools/cat/agents.js';
import { getAccessGrants } from '../read.js';
import { techniqueGrantOf } from '@dojo/shared';

const seedAgent = (id: string, parent: string | null): void => {
  mockDb.current!.prepare(`INSERT INTO agents (id, name, status, config, spawn_depth, parent_agent, created_by, created_at, updated_at)
    VALUES (?, ?, 'idle', '{}', ?, ?, 'owner', datetime('now'), datetime('now'))`).run(id, id, parent ? 1 : 0, parent);
};
const update = (by: string, args: Record<string, unknown>) =>
  agentsHandlers['update_agent']!({ agentId: by, args } as never);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO config (key, value, updated_at) VALUES ('primary_agent_id', 'main-agent', datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  seedAgent('main-agent', null);
  seedAgent('helper', 'main-agent');
  seedAgent('other-helper', 'main-agent');
  platform.clearPlatformConfigCache();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a list that names every one gives every one', () => {
  it('every technique and every tool group, sent as lists', async () => {
    await update('main-agent', { agent_id: 'helper', grants: { techniques: ['only-one'], tools: { categories: ['Meta'] } } });
    const out = await update('main-agent', { agent_id: 'helper', grants: { techniques: ['*'], tools: { categories: ['*'] } } });
    expect(out.isError, out.content).toBeFalsy();
    expect(techniqueGrantOf(getAccessGrants('helper'))).toBe('*');
    expect(getAccessGrants('helper').tools.categories).toBe('*');
  });

  it('an agent holding a bounded list cannot give every one that way', async () => {
    await update('main-agent', { agent_id: 'helper', grants: { techniques: ['only-one'] } });
    await update('main-agent', { agent_id: 'other-helper', grants: { techniques: [] } });
    const out = await update('helper', { agent_id: 'other-helper', grants: { techniques: ['*'] } });
    expect(out.isError).toBe(true);
    expect(out.content).toContain('techniques');
    expect(techniqueGrantOf(getAccessGrants('other-helper'))).toEqual([]);
  });
});
