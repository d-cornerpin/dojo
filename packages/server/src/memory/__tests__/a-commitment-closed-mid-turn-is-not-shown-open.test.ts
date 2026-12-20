// The recall lane's commitments snapshot is read from the board on every model call of a turn: a commitment a
// tool closed mid-turn is not listed as open on the next call, while the search itself runs once a minute.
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

// Each case has its own agent: the lane's cache lives for the module.
let AGENT = '';
let n = 0;
const NOW = Date.parse('2026-08-30T18:00:00Z');

beforeEach(() => {
  AGENT = `agent-mid-turn-${++n}`;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  embed.mockClear();
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Mid', 'idle', '{}')").run(AGENT);
  db.prepare(
    `INSERT INTO turns (agent_id, turn_number, kind, started_at, answered) VALUES (?, 1, 'user', datetime('now'), 0)`,
  ).run(AGENT);
  db.prepare(
    `INSERT INTO messages (id, agent_id, role, lane, sender_id, content, display_kind, display_tier,
                           turn_number, provenance, authorized, token_count, created_at)
     VALUES ('m1', ?, 'user', 'owner', 'owner', 'please send the courier the invoice today', 'user-text',
             'user-visible', 1, 'live', 1, 10, ?)`,
  ).run(AGENT, NOW - 60_000);
  db.prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent,
                       wakes, closes_thread, title, opened_at, updated_at, closed_at)
     VALUES ('cmt:aaaaaaaa', 'commitment', ?, 'agent', 'tracker', 'cmt:aaaaaaaa', 'open',
             'tracker', 0, 0, 'Send the courier the invoice', ?, ?, NULL)`,
  ).run(AGENT, NOW - 7_200_000, NOW - 7_200_000);
});

afterEach(() => {
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a commitment closed mid-turn', () => {
  it('is not listed as open on the next model call of the turn', async () => {
    const first = await buildRecallLaneMessage(AGENT, true, null);
    expect(first.commitments).toContain('Send the courier the invoice');

    mockDb.current!.prepare("UPDATE work SET state = 'abandoned', closed_at = ? WHERE id = 'cmt:aaaaaaaa'").run(NOW + 5_000);
    vi.setSystemTime(NOW + 10_000);
    const second = await buildRecallLaneMessage(AGENT, true, null);

    expect(second.commitments ?? '').not.toContain('Send the courier the invoice');
  });

  it('runs the search once within the minute', async () => {
    await buildRecallLaneMessage(AGENT, true, null);
    vi.setSystemTime(NOW + 10_000);
    await buildRecallLaneMessage(AGENT, true, null);
    expect(embed).toHaveBeenCalledTimes(1);
  });
});
