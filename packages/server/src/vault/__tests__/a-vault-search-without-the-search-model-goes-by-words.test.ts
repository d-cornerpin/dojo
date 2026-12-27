// While the search model is away, vault_search finds the entries that hold every word asked for, and says so.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async () => { throw new Error('away'); },
  isEmbeddingBackendUnavailable: () => true, warnEmbeddingBackendAbsentOnce: () => undefined,
}));

import { runMigrations } from '../../db/migrations.js';
import { createEntry } from '../store.js';
import { executeVaultSearch } from '../tools.js';

const search = (query: string, type?: string) => executeVaultSearch('a1', { query, type });

beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('a1', 'Desk', 'idle')").run();
  await createEntry({ agentId: 'a1', type: 'fact', content: 'Appointment with the dentist is on Friday at nine' });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('vault_search while the search model is away', () => {
  it('finds a memory by its words in any order, with no similarity, and says meaning is off', async () => {
    const out = await search('dentist appointment');
    expect(out).toContain('Appointment with the dentist');
    expect(out).toContain('search by meaning is off');
    expect(out).not.toContain('Similarity');
  });

  it('a miss does not claim a search by meaning', async () => {
    const out = await search('dentist invoice');
    expect(out).toContain('No vault entry matched');
    expect(out).toContain('search by meaning is off');
    expect(out).not.toContain('by meaning or');
  });

  it('keeps to the kind asked for', async () => {
    expect(await search('dentist appointment', 'preference')).toContain('No vault entry matched');
    expect(await search('dentist appointment', 'fact')).toContain('Appointment with the dentist');
  });
});
