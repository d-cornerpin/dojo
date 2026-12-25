// A negative page size is not SQLite's "no limit": history answers at least one row and never the whole table.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { chatRouter } from '../chat.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES ('a1', 'a1', 'idle', '{}')").run();
  for (const content of ['one', 'two', 'three']) insertMessage({ agentId: 'a1', role: 'user', lane: 'owner', senderId: 'owner', content });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a history page size', () => {
  it('below one gives one row', async () => {
    const body = await (await chatRouter.request('/a1/messages?limit=-1')).json() as { data: unknown[] };
    expect(body.data).toHaveLength(1);
  });
});
