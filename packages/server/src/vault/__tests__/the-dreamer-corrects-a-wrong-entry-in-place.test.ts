// The Dreamer can correct a wrong memory in place, and every name its always-loaded list adds to the shared default is a tool it may call.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { forgetAccessGrants } from '../../agent/access/read.js';
import { getFilteredTools } from '../../agent/tools/surface.js';
import { DEFAULT_ALWAYS_LOADED_TOOLS, getAgentAlwaysLoadedTools, partitionToolsForApiCall } from '../../tools/tool-docs.js';
import { DREAMER_TOOLS_POLICY } from '../dreamer-agent.js';

const DREAMER = 'dreamer';
const surface = (): string[] => getFilteredTools(DREAMER).map((t) => t.name);
const head = (): string[] =>
  partitionToolsForApiCall(DREAMER, getFilteredTools(DREAMER), getAgentAlwaysLoadedTools(DREAMER)).alwaysLoaded.map((t) => t.name);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('dreamer_agent_id', ?)").run(DREAMER);
  db.prepare("INSERT INTO agents (id, name, status, classification, tools_policy) VALUES (?, 'Dreamer', 'idle', 'sensei', ?)")
    .run(DREAMER, DREAMER_TOOLS_POLICY);
  clearPlatformConfigCache();
  forgetAccessGrants();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; clearPlatformConfigCache(); forgetAccessGrants(); });

describe('the Dreamer corrects a wrong entry in place', () => {
  it('the set-up gives the Dreamer the vault tools it holds today', () => {
    expect(surface()).toContain('vault_forget');
    expect(head()).toContain('vault_forget');
  });

  it('the Dreamer may call vault_update, and it is in the tools sent on every call', () => {
    expect(surface()).toContain('vault_update');
    expect(head()).toContain('vault_update');
  });

  it('every name its always-loaded list adds to the shared default is a tool it may call', () => {
    const always = getAgentAlwaysLoadedTools(DREAMER);
    expect(always).not.toContain('contacts_overview');
    expect(always).not.toContain('send_to_agent');
    for (const name of always.filter((n) => !DEFAULT_ALWAYS_LOADED_TOOLS.includes(n))) expect(surface(), name).toContain(name);
  });

  it('the Dreamer may not message other agents', () => {
    expect(surface()).not.toContain('send_to_agent');
  });
});
