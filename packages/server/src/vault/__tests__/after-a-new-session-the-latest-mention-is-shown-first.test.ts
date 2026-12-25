// Between a new session and the night, the copied conversation is recalled from its latest line backwards.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { archiveAgentConversation } from '../archive.js';
import { unfiledArchiveBridgeLines } from '../retrieval.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  for (const id of ['primary', 'dreamer']) {
    mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, ?, 'idle', '{}')").run(id, id);
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('after a new session the latest mention is shown first', () => {
  it('shows the correction at the end of a long talk', () => {
    for (let i = 1; i <= 6; i++) insertMessage({ agentId: 'primary', role: 'user', content: `The garage keypad code is ${i}000.` });
    archiveAgentConversation('primary', true);
    expect(unfiledArchiveBridgeLines('primary', 'garage keypad code')[0]).toContain('6000');
  });
});
