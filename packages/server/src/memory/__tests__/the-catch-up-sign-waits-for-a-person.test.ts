// The sign that older memory is being summarized starts on a turn a person asked for, never on another agent's message.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../vault/archive.js', () => ({ archiveMessagesBeforeCompaction: () => 'archive-1', isDreamerIgnored: () => false, getArchiveHighWaterMark: () => null }));
const frames: unknown[] = [];
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: unknown) => { frames.push(f); } }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { writeUncondensedPlaceholders, showCatchUpAtTurnStart } from '../out-of-view.js';
import { withLock } from '../../db/with-lock.js';

const A = 'agent-sign';
const B = 'agent-peer';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'A', 'idle')").run(A);
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'B', 'idle')").run(B);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

it('a peer row shows no sign; the owner\'s next message does', async () => {
  const { seq } = insertMessage({ agentId: A, role: 'user', lane: 'owner', senderId: 'owner', content: 'An old ask.' });
  insertMessage({ agentId: A, role: 'assistant', content: 'An old answer.' });
  await withLock(`compact:${A}`, async () => expect(writeUncondensedPlaceholders(A, seq)).toBe(1));
  mockDb.current!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(`memory_catch_up.${A}`, JSON.stringify({ at: 1, askedThrough: seq }));
  frames.length = 0;

  insertMessage({ agentId: A, role: 'user', lane: 'a2a', sourceAgentId: B, content: 'A note from a peer.' });
  showCatchUpAtTurnStart(A);
  expect(JSON.stringify(frames)).not.toContain('older memory');

  insertMessage({ agentId: A, role: 'user', lane: 'owner', senderId: 'owner', content: 'A new ask.' });
  showCatchUpAtTurnStart(A);
  expect(JSON.stringify(frames)).toContain('Summarizing older memory');
});
