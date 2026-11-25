// The project manager lives mostly in the present: its conversation tail reads only the last week, so its
// reading cost stays level however long it runs. Past decisions reach it through the task file, not the tail.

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

describe("the manager's tail reads only its last week", () => {
  it('a message from a month ago is not in the tail; this week is', () => {
    conversationRow('old', 30);
    conversationRow('recent', 2);
    conversationRow('today', 0);
    const ids = boardAgentRows('pm', 10, null, null).tail.map((m) => m.id);
    expect(ids).toEqual(['recent', 'today']);
  });

  it('with nothing this week the tail is empty, not the old history', () => {
    conversationRow('old', 30);
    expect(boardAgentRows('pm', 10, null, null).tail).toEqual([]);
  });
});
