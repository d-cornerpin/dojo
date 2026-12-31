// The commitments snapshot comes from the work board, so a turn whose rows are all too short to search by still
// lists what the agent owes, and recalls nothing.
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

const embed = vi.hoisted(() => vi.fn(async () => new Float32Array([1, 0, 0, 0])));
vi.mock('../embeddings.js', async (original) => ({ ...(await original<object>()), generateEmbedding: embed }));
vi.mock('../vector-search.js', () => ({ vectorSearchMany: async () => [{}], vectorSearch: async () => [] }));

import { buildRecallLaneMessage } from '../recall-lane.js';
import { runMigrations } from '../../db/migrations.js';

const AGENT = 'agent-short-reply';
const NOW = Date.parse('2026-08-30T18:00:00Z');

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Short', 'idle', '{}')").run(AGENT);
  db.prepare(
    `INSERT INTO messages (id, agent_id, role, lane, sender_id, content, display_kind, display_tier,
                           provenance, authorized, token_count, created_at)
     VALUES ('m1', ?, 'user', 'owner', 'owner', 'yes do it', 'user-text', 'user-visible', 'live', 1, 3, ?)`,
  ).run(AGENT, NOW - 60_000);
  db.prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent,
                       wakes, closes_thread, title, opened_at, updated_at, closed_at)
     VALUES ('cmt:aaaaaaaa', 'commitment', ?, 'agent', 'tracker', 'cmt:aaaaaaaa', 'open',
             'tracker', 0, 0, 'Send the courier the invoice', ?, ?, NULL)`,
  ).run(AGENT, NOW - 7_200_000, NOW - 7_200_000);
  db.prepare(
    `INSERT INTO vault_entries (id, agent_id, type, content, confidence, is_permanent, is_pinned, is_obsolete, created_at, updated_at)
     VALUES ('v1', ?, 'fact', 'The boiler was serviced in May', 1, 0, 0, 0, datetime('now'), datetime('now'))`,
  ).run(AGENT);
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a turn whose only words are very short', () => {
  it('still lists the open promises, and searches for nothing', async () => {
    const blocks = await buildRecallLaneMessage(AGENT, true, null);

    expect(blocks.commitments).toContain('Send the courier the invoice');
    expect(blocks.recall).toBeNull();
    expect(embed).not.toHaveBeenCalled();
  });
});
