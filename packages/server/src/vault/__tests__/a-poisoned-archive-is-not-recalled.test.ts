// An archive the Dreamer gave up on (poisoned) is never filed, so it must not keep surfacing as raw recall.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { getUnfiledArchivesForAgent } from '../archive-store.js';

const AGENT = 'agent-archive';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Helper', 'idle', '{}')").run(AGENT);
  const insert = db.prepare(`INSERT INTO vault_conversations (id, agent_id, messages, message_count, token_count, earliest_at, latest_at, is_processed, poisoned)
                VALUES (?, ?, '[]', 0, 0, '2026-12-01 00:00:00', '2026-12-01 01:00:00', 0, ?)`);
  insert.run('healthy', AGENT, 0);
  insert.run('poisoned', AGENT, 1);
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a poisoned archive is not recalled', () => {
  it('only the unfiled archive the Dreamer can still read is offered', () => {
    expect(getUnfiledArchivesForAgent(AGENT).map((a) => a.id)).toEqual(['healthy']);
  });
});
