// Paging back from an id that names none of the agent's messages says so, never the newest page as if it were older.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { recallRecentThread } from '../recall.js';

const A = 'agent-paging';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'A', 'idle')").run(A);
  insertMessage({ agentId: A, role: 'user', lane: 'owner', senderId: 'owner', content: 'the newest words' });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

it('an unknown before_id is named and no page is shown', () => {
  const out = recallRecentThread(A, { turnCount: 5, includeToolCalls: true, scope: 'all', beforeId: 'nope-nope' });
  expect(out).toContain('No message of yours has the id "nope-nope"');
  expect(out).not.toContain('the newest words');
});
