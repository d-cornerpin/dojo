// A saved memory carries the day it is where the owner lives, not the day in Greenwich.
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
import { executeVaultRemember } from '../tools.js';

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
});
