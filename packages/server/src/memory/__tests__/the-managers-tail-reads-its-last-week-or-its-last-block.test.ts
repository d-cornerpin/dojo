// The project manager lives mostly in the present: its conversation tail reads the last week, or its last block of
// rows when the week holds fewer, so its reading cost stays level and a quiet manager still sees its last exchange.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { boardAgentRows } from '../store.js';

const DAY = 24 * 60 * 60 * 1000;

function conversationRow(id: string, daysAgo: number): void {
  insertMessage({ id, agentId: 'pm', role: 'user', content: `message ${id}` });
  mockDb.current!.prepare("UPDATE messages SET lane = 'a2a', source_agent_id = 'worker', created_at = ? WHERE id = ?").run(Date.now() - daysAgo * DAY, id);
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('pm', 'PM', 'idle')").run();
});

describe("the manager's tail reads its last week, or its last block when the week holds fewer", () => {
  it('a busy week: a message from a month ago is not in the tail; this week is', () => {
    conversationRow('old', 30);
    conversationRow('recent', 2);
    conversationRow('today', 0);
    const ids = boardAgentRows('pm', 2, null, null).tail.map((m) => m.id);
    expect(ids).toEqual(['recent', 'today']);
  });

  it('a quiet week: the last block of rows still shows, older ones do not', () => {
    for (let i = 0; i < 4; i++) conversationRow(`old-${i}`, 30 - i);
    conversationRow('recent', 1);
    const ids = boardAgentRows('pm', 2, null, null).tail.map((m) => m.id);
    expect(ids).toEqual(['old-3', 'recent']);
  });

  it('nothing this week: the tail is the last block, not empty', () => {
    for (let i = 0; i < 4; i++) conversationRow(`old-${i}`, 30 - i);
    expect(boardAgentRows('pm', 2, null, null).tail.map((m) => m.id)).toEqual(['old-2', 'old-3']);
  });
});
