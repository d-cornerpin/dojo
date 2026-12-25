// grants.techniques "*" means every technique: the argument repair must not make it a list of one.
// Driven through executeTool with update_agent.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));

import { runMigrations } from '../../../db/migrations.js';
import { executeTool, toolResultOf } from '../index.js';
import { mayUseTechnique } from '../../access/read.js';

describe('update_agent with techniques "*"', () => {
  it('leaves the helper able to use a technique', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    const add = mockDb.current.prepare(
      "INSERT INTO agents (id, name, status, config, classification, spawn_depth, created_by) VALUES (?, ?, 'idle', '{}', ?, ?, 'system')");
    add.run('main', 'main', 'sensei', 0);
    add.run('helper', 'helper', 'apprentice', 1);
    const answer = toolResultOf(await executeTool('main', {
      id: 'tc-1', name: 'update_agent', arguments: { agent_id: 'helper', grants: { techniques: '*' } },
    }));
    expect(answer.content).not.toMatch(/^Error/);
    expect(mayUseTechnique('helper', 'website-uptime-check')).toBe(true);
  });
});
