// The date inside a saved memory is part of what it says: saving neither removes it nor puts today in its place.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), generateEmbedding: vi.fn(async () => { throw new Error('no embedder'); }), queueEmbedding: vi.fn(),
}));

import { runMigrations } from '../../db/migrations.js';
import { executeVaultRemember } from '../tools.js';
import { listEntries } from '../store.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES ('desk', 'Desk', 'idle', '{}')").run();
});

describe('saving a dated fact', () => {
  for (const text of ['The lease expired on 2024-06-01 after five years.', 'During a conversation on 2024-06-01, the landlord agreed to repaint.']) {
    it(`keeps the date in "${text}"`, async () => {
      await executeVaultRemember('desk', { content: text, type: 'event' });
      expect(listEntries({}).map((e) => e.content).join('\n')).toContain(text);
    });
  }
});
