// Grants written inside update_agent's permissions go through the one grant check and writer, with the same record.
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
import { getAccessGrants, toolGrantsFor } from '../read.js';

const db = (): Database.Database => mockDb.current!;
const seedAgent = (id: string, parent: string | null): void => {
  db().prepare(`INSERT INTO agents (id, name, status, config, spawn_depth, parent_agent, created_by, created_at, updated_at)
    VALUES (?, ?, 'idle', '{}', ?, ?, 'owner', datetime('now'), datetime('now'))`).run(id, id, parent ? 1 : 0, parent);
};
const update = (by: string, args: Record<string, unknown>) =>
  agentsHandlers['update_agent']!({ agentId: by, args } as never);
const auditDetails = (): string[] =>
  (db().prepare("SELECT detail FROM audit_log WHERE target = 'helper' AND result = 'success'").all() as Array<{ detail: string | null }>)
    .map((r) => r.detail ?? '');

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO config (key, value, updated_at) VALUES ('primary_agent_id', 'main-agent', datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  seedAgent('main-agent', null);
  seedAgent('helper', 'main-agent');
  seedAgent('other-helper', 'main-agent');
  platform.clearPlatformConfigCache();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('grants sent inside permissions go through the one grant door', () => {
  it('the main agent\'s grant inside permissions is applied and recorded like one sent as grants', async () => {
    const out = await update('main-agent', { agent_id: 'helper', permissions: { grants: { household: true } } });
    expect(out.isError).toBeFalsy();
    expect(getAccessGrants('helper').household).toBe(true);
    expect(auditDetails().some((d) => d.startsWith('grants:'))).toBe(true);
  });

  it('a tools policy changes the grants every door reads, beside a grant sent with it', async () => {
    const out = await update('main-agent', { agent_id: 'helper', tools: { deny: ['web_search'] }, grants: { household: true } });
    expect(out.isError).toBeFalsy();
    expect(toolGrantsFor('helper').deny).toContain('web_search');
    expect(getAccessGrants('helper').household).toBe(true);
    expect(auditDetails().some((d) => d.includes('tools.deny'))).toBe(true);
  });

  it('a grant inside permissions that the caller may not give is refused, the field named, and nothing is written', async () => {
    const out = await update('helper', { agent_id: 'other-helper', permissions: { grants: { household: true } } });
    expect(out.isError).toBe(true);
    expect(out.content).toContain('household');
    expect(getAccessGrants('other-helper').household).not.toBe(true);
  });
});
