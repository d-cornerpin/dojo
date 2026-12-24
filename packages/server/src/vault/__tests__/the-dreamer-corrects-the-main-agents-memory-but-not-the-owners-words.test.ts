// The Dreamer may correct or retire a memory the main agent saved, but never an entry holding the owner's own words.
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
vi.mock('../../memory/embeddings.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).distinctEmbeddingsMock());

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { createEntry, getEntry, OWNER_VAULT_AGENT_ID } from '../store.js';
import { executeVaultUpdate, executeVaultForget } from '../tools.js';

const OLD = 'the spare key is in the blue binder';
const NEW = 'the spare key is in the red binder';

async function seed(agentId: string, source: string, permanent = false): Promise<string> {
  const e = await createEntry({ agentId, agentName: agentId, type: 'fact', content: OLD, tags: [], isPinned: permanent, isPermanent: permanent, source });
  return e.id;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  const put = db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
  put.run('primary_agent_id', 'main-agent');
  put.run('dreamer_agent_id', 'dreamer');
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('main-agent', 'Main', 'idle', 'sensei'), ('dreamer', 'Dreamer', 'idle', 'sensei'), ('helper-one', 'Helper One', 'idle', 'ronin')").run();
  clearPlatformConfigCache();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  clearPlatformConfigCache();
});

describe('the Dreamer corrects the main agent\'s memory but not the owner\'s words', () => {
  it('updates an entry the main agent saved, keeping its id', async () => {
    const id = await seed('main-agent', 'agent');
    const out = await executeVaultUpdate('dreamer', { entry_id: id, new_content: NEW, reason: 'it moved' });
    expect(out.startsWith('Updated [fact] entry')).toBe(true);
    expect(getEntry(id)!.content).toBe(NEW);
  });

  it('marks an entry the main agent saved obsolete', async () => {
    const id = await seed('main-agent', 'agent');
    const out = executeVaultForget('dreamer', { entry_id: id, reason: 'wrong' });
    expect(out.startsWith('Marked as obsolete')).toBe(true);
    expect(getEntry(id)!.isObsolete).toBe(true);
  });

  it.each([
    ['a main-agent entry holding the owner\'s words', 'main-agent', 'owner'],
    ['an entry the owner typed himself', OWNER_VAULT_AGENT_ID, 'owner'],
  ])('refuses %s, truthfully, and leaves it as it is', async (_name, agentId, source) => {
    const id = await seed(agentId, source);
    const update = await executeVaultUpdate('dreamer', { entry_id: id, new_content: NEW, reason: 'it moved' });
    const forget = executeVaultForget('dreamer', { entry_id: id, reason: 'wrong' });
    for (const out of [update, forget]) {
      expect(out).toMatch(/^Refused: .*owner's own words/);
      expect(out).not.toContain('not found');
    }
    expect(getEntry(id)!.content).toBe(OLD);
    expect(getEntry(id)!.isObsolete).toBe(false);
  });

  it('refuses the Dreamer a main-agent entry saved word-for-word and permanent before 4.0', async () => {
    const id = await seed('main-agent', 'agent', true);
    const update = await executeVaultUpdate('dreamer', { entry_id: id, new_content: NEW, reason: 'it moved' });
    const forget = executeVaultForget('dreamer', { entry_id: id, reason: 'wrong' });
    for (const out of [update, forget]) {
      expect(out).toMatch(/^Refused: .*owner's own words/);
      expect(out).not.toContain('not found');
    }
    expect(getEntry(id)!.content).toBe(OLD);
    expect(getEntry(id)!.isObsolete).toBe(false);
  });

  it('a helper still gets "not found" for the main agent\'s entry', async () => {
    const id = await seed('main-agent', 'agent');
    const out = await executeVaultUpdate('helper-one', { entry_id: id, new_content: NEW, reason: 'test' });
    expect(out).toBe(`Error: Vault entry "${id}" not found.`);
    expect(getEntry(id)!.content).toBe(OLD);
  });
});
