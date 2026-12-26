// The update that brings Activity counts every message said before it as seen, at the time it was said.
import { expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));

import { runMigrations } from '../migrations.js';

it('marks the agents\' words and no one else\'s', () => {
  const db = mockDb.current = new Database(':memory:');
  runMigrations();
  db.exec(`DROP INDEX ix_msg_said; DROP INDEX ix_turn_artifacts_turn; DROP INDEX ix_work_result_delivery; ALTER TABLE messages DROP COLUMN seen_at; DELETE FROM _migrations WHERE name LIKE '930%';
    INSERT INTO agents (id, name, status, config) VALUES ('a', 'Desk', 'idle', '{}');
    INSERT INTO messages (id, agent_id, role, content, created_at) VALUES ('said', 'a', 'assistant', 'Done', 5000), ('asked', 'a', 'user', 'Go', 4000)`);
  runMigrations();
  expect(db.prepare('SELECT id, seen_at FROM messages ORDER BY id').all()).toEqual([{ id: 'asked', seen_at: null }, { id: 'said', seen_at: 5000 }]);
});
