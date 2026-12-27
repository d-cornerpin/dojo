// A memory carries the day it is where the owner lives, not the day in Greenwich: as it is saved, and wherever it is
// shown again.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../work/obligation-memory.js', async (orig) => ({ ...(await orig<object>()), isObligationNote: async () => false }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async () => { throw new Error('away'); },
  isEmbeddingBackendUnavailable: () => true, warnEmbeddingBackendAbsentOnce: () => undefined,
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { archiveAgentConversation } from '../archive.js';
import { pinnedContextSection, unfiledArchiveBridgeLines } from '../retrieval.js';
import { executeVaultExpand, executeVaultRemember, executeVaultSearch } from '../tools.js';

const zone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = 'America/Los_Angeles';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-27T04:00:00Z'));   // 20:00 on the 26th there
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('a1', 'Desk', 'idle')").run();
});
afterEach(() => {
  vi.useRealTimers();
  if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  mockDb.current?.close(); mockDb.current = null;
});

describe('a memory saved in the evening', () => {
  it('is dated today', async () => {
    expect(await executeVaultRemember('a1', { content: 'The dentist visit moved to Friday', type: 'fact' }))
      .toContain('[2026-12-26] The dentist visit moved to Friday');
  });

  it('is shown with that day when it is pinned, found and opened', async () => {
    await executeVaultRemember('a1', { content: 'The dentist visit moved to Friday', type: 'fact', pin: true });
    // SQLite's own clock does not follow the faked one.
    mockDb.current!.prepare(`UPDATE vault_entries SET created_at = '2026-12-27 04:00:00'`).run();
    const { section, entryIds } = pinnedContextSection('a1');
    expect(section).toContain('- [pinned, 2026-12-26] [2026-12-26] The dentist visit');
    const evening = 'Created: Dec 26, 2026, 08:00 PM UTC-08:00';
    expect(await executeVaultSearch('a1', { query: 'dentist' })).toContain(evening);
    expect(executeVaultExpand('a1', { entry_id: entryIds[0] })).toContain(evening);
  });
});

describe('a talk of the evening that is not filed yet', () => {
  it('is recalled with the local time', async () => {
    mockDb.current!.prepare("INSERT INTO agents (id, name, status) VALUES ('dreamer', 'Dreamer', 'idle')").run();
    insertMessage({ agentId: 'a1', role: 'user', content: 'The garage keypad code is 6000.' });
    mockDb.current!.prepare('UPDATE messages SET created_at = ?').run(Date.now());
    archiveAgentConversation('a1', true);
    const evening = '[Dec 26, 2026, 08:00 PM UTC-08:00] The garage';
    expect(unfiledArchiveBridgeLines('a1', 'garage keypad code')[0]).toContain(evening);
    expect(await executeVaultSearch('a1', { query: 'garage keypad' })).toContain(evening);
  });
});
