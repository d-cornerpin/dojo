// With the first account of a kind signed out, a tool names the connected one as where it goes.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => mockDb.current!,
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-named-account-test', 'dojo.db'),
  };
});

import { runMigrations } from '../../../db/migrations.js';
import { insertGoogleAccount } from '../../../google/accounts.js';
import { insertMicrosoftAccount } from '../../../microsoft/accounts.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { renderMsAccess } from '../../../prompt/assembler.js';
import { getFilteredTools } from '../surface.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES ('primary', 'Agent')`).run();
  mockDb.current.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')`).run();
  clearPlatformConfigCache();
  insertGoogleAccount({ id: 'agent', kind: 'agent', position: 1, email: 'gone@example.com', connected: false });
  insertGoogleAccount({ id: 'g2', kind: 'agent', position: 2, email: 'live@example.com', connected: true });
  insertMicrosoftAccount({ id: 'agent', kind: 'agent', position: 1, email: 'gone@example.org', connected: false });
  insertMicrosoftAccount({ id: 'm2', kind: 'agent', position: 2, email: 'live@example.org', connected: true });
});

afterEach(() => { mockDb.current?.close(); });

describe('a tool names the account that is signed in', () => {
  it('never the signed-out first one', () => {
    const texts = getFilteredTools('primary').map((t) => t.description).join('\n');
    expect(texts).toContain("[Routes to live@example.com, agent's Google account]");
    expect(texts).toContain("[Routes to live@example.org, agent's Microsoft account]");
    expect(texts + renderMsAccess('primary')).not.toContain('gone@');
  });
});
