// A helper recalls the household memories only while the main agent's grant says so; no other agent can give it.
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
import { listEntries } from '../store.js';

const db = (): Database.Database => mockDb.current!;
const seedAgent = (id: string, parent: string | null): void => {
  db().prepare(`INSERT INTO agents (id, name, status, config, spawn_depth, parent_agent, created_by, created_at, updated_at)
    VALUES (?, ?, 'idle', '{}', ?, ?, 'owner', datetime('now'), datetime('now'))`).run(id, id, parent ? 1 : 0, parent);
};
const seedEntry = (id: string, agentId: string): void => {
  db().prepare("INSERT INTO vault_entries (id, agent_id, type, content) VALUES (?, ?, 'fact', ?)").run(id, agentId, `fact from ${agentId}`);
};
const grant = (by: string, to: string, household: boolean) =>
  agentsHandlers['update_agent']!({ agentId: by, args: { agent_id: to, grants: { household } } } as never);
const recalled = (agentId: string): string[] => listEntries({ agentId, includeOwnerScope: true, limit: 50 }).map((e) => e.id).sort();

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO config (key, value, updated_at) VALUES ('primary_agent_id', 'main-agent', datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  seedAgent('main-agent', null);
  seedAgent('helper', 'main-agent');
  seedAgent('other-helper', 'main-agent');
  platform.clearPlatformConfigCache();
  seedEntry('e-main', 'main-agent');
  seedEntry('e-owner', 'manual');
  seedEntry('e-helper', 'helper');
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a helper reads the household memories only with the main agent\'s grant', () => {
  it('without the grant a helper recalls only its own and the owner\'s entries', () => {
    expect(recalled('helper')).toEqual(['e-helper', 'e-owner']);
  });

  it('the main agent\'s grant adds the household entries, and withdrawing it takes them away', async () => {
    expect((await grant('main-agent', 'helper', true)).isError).toBeFalsy();
    expect(recalled('helper')).toEqual(['e-helper', 'e-main', 'e-owner']);
    expect((await grant('main-agent', 'helper', false)).isError).toBeFalsy();
    expect(recalled('helper')).toEqual(['e-helper', 'e-owner']);
  });

  it('a helper granting it to another helper is refused, the field named', async () => {
    const out = await grant('helper', 'other-helper', true);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('household');
    expect(recalled('other-helper')).toEqual(['e-owner']);
  });
});
