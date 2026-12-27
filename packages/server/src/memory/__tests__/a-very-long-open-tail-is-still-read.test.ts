// More open messages than SQLite takes as separate variables are still read in one go.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage, subjectKindsBySeq } from '../message-store.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the subjects of a very long open tail', () => {
  it('are read for 40,000 messages', () => {
    mockDb.current!.prepare("INSERT INTO agents (id, name, status) VALUES ('a1', 'Desk', 'idle')").run();
    insertMessage({ agentId: 'a1', role: 'user', lane: 'owner', content: 'hello' });
    const seq = mockDb.current!.prepare('SELECT seq FROM messages').pluck().get() as number;
    expect([...subjectKindsBySeq('a1', Array.from({ length: 40_000 }, (_, i) => seq + i)).keys()]).toEqual([seq]);
  });
});
