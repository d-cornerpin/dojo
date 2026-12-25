// The tools a helper is shown follow the widest level among the kind's default and its connected accounts, so a
// grant on one account alone is enough to be offered them; the other account stays refused at the door.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';
import { runMigrations } from '../../../db/migrations.js';
import { getFilteredTools } from '../../tools/surface.js';
import { forgetAccessGrants, widestIntegrationLevel } from '../read.js';
import { accountRefusal } from '../workspace.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
  grants.tools.categories = '*';
  grants.integrations.google.accounts = { one: 'read' };
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config, classification, permissions) VALUES ('h', 'Helper', 'idle', '{}', 'apprentice', ?)")
    .run(JSON.stringify({ grants }));
  for (const [id, position] of [['one', 1], ['two', 2]] as const) {
    mockDb.current.prepare("INSERT INTO google_accounts (id, kind, position, email, connected) VALUES (?, 'user', ?, ?, 1)").run(id, position, `${id}@example.com`);
  }
  forgetAccessGrants();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('one account of two granted', () => {
  it('shows the read tools, not the write ones, and leaves the other account refused', () => {
    const offered = getFilteredTools('h').map((t) => t.name);
    expect(offered).toContain('user_gmail_search');
    expect(offered).not.toContain('user_gmail_draft');
    expect(widestIntegrationLevel('h', 'google', 'agent')).toBe('none');
    const door = (id: string) => accountRefusal('h', { name: 'user_gmail_search' }, 'google', { id, kind: 'user', enabledServices: null });
    expect(door('one')).toBeNull();
    expect(door('two')).toContain('Permission denied');
  });

  it('shows no tool of a kind whose connected accounts are all off, whatever the kind default says', () => {
    const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
    grants.tools.categories = '*';
    grants.integrations.google = { agent: 'none', user: 'read', accounts: { one: 'none', two: 'none' } };
    mockDb.current!.prepare("UPDATE agents SET permissions = ? WHERE id = 'h'").run(JSON.stringify({ grants }));
    expect(getFilteredTools('h').filter((t) => t.name.startsWith('user_'))).toEqual([]);
  });
});
