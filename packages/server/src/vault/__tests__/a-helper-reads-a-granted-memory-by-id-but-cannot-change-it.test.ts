// A helper holding the main agent's household grant opens a granted memory by id, but only reading follows the grant; changing stays author-gated.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({
  enforceModelCapabilities: vi.fn(),
  injectAttachmentBlocks: vi.fn(),
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }),
}));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: vi.fn(async () => new Float32Array(8)), queueEmbedding: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import * as platform from '../../config/platform.js';
import { agentsHandlers } from '../../agent/tools/cat/agents.js';
import { getEntry } from '../store.js';
import { executeVaultExpand, executeVaultUpdate } from '../tools.js';

const db = (): Database.Database => mockDb.current!;
const seedAgent = (id: string, parent: string | null): void => {
  db().prepare(`INSERT INTO agents (id, name, status, config, spawn_depth, parent_agent, created_by, created_at, updated_at)
    VALUES (?, ?, 'idle', '{}', ?, ?, 'owner', datetime('now'), datetime('now'))`).run(id, id, parent ? 1 : 0, parent);
};
const seedEntry = (id: string, agentId: string, content: string): void => {
  db().prepare("INSERT INTO vault_entries (id, agent_id, type, content) VALUES (?, ?, 'fact', ?)").run(id, agentId, content);
};
const read = (agentId: string, entryId: string) => executeVaultExpand(agentId, { entry_id: entryId });
const change = (agentId: string, entryId: string, newContent: string) =>
  executeVaultUpdate(agentId, { entry_id: entryId, new_content: newContent, reason: 'test' });

beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO config (key, value, updated_at) VALUES ('primary_agent_id', 'main-agent', datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  seedAgent('main-agent', null);
  seedAgent('helper', 'main-agent');
  seedAgent('other-helper', 'main-agent');
  platform.clearPlatformConfigCache();
  seedEntry('e-main', 'main-agent', 'the main agent household fact');
  seedEntry('e-owner', 'manual', 'the owner household fact');
  seedEntry('e-helper', 'helper', 'the helper own fact');
  seedEntry('e-other', 'other-helper', 'the other helper private fact');
  // The main agent's household grant is setup here, not the behaviour pinned by this file.
  const granted = await agentsHandlers['update_agent']!({ agentId: 'main-agent', args: { agent_id: 'helper', grants: { household: true } } } as never);
  if (granted.isError) throw new Error(`grant setup failed: ${granted.content}`);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a helper reads a granted memory by id but cannot change it', () => {
  it('the granted helper opens the main agent memory by id, vault_update on it answers not found', async () => {
    expect(read('helper', 'e-main')).toContain('the main agent household fact');
    expect(await change('helper', 'e-main', 'the helper rewrote it')).toBe('Error: Vault entry "e-main" not found.');
    expect(getEntry('e-main')!.content).toBe('the main agent household fact');
  });

  it('the helper reads and changes the owner memory and its own', async () => {
    expect(read('helper', 'e-owner')).toContain('the owner household fact');
    expect(await change('helper', 'e-owner', 'the owner fact corrected')).toContain('Updated [fact] entry e-owner.');
    expect(getEntry('e-owner')!.content).toBe('the owner fact corrected');
    expect(read('helper', 'e-helper')).toContain('the helper own fact');
    expect(await change('helper', 'e-helper', 'the helper fact corrected')).toContain('Updated [fact] entry e-helper.');
  });

  it('the helper cannot read or change another helper memory by id', async () => {
    expect(read('helper', 'e-other')).toBe('Error: Vault entry "e-other" not found.');
    expect(await change('helper', 'e-other', 'changed by the helper')).toBe('Error: Vault entry "e-other" not found.');
    expect(getEntry('e-other')!.content).toBe('the other helper private fact');
  });

  it('the main agent reads and changes another helper memory by id', async () => {
    expect(read('main-agent', 'e-other')).toContain('the other helper private fact');
    expect(await change('main-agent', 'e-other', 'corrected by the main agent')).toContain('Updated [fact] entry e-other.');
  });
});
