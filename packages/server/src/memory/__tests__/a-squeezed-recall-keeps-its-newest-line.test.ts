// When the recall lane must shrink, the oldest recalled line goes first: the newest line is the one the block's
// head says supersedes the others, so it is the last to go.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { renderRecallLane, truncateRecallLane } from '../recall-lane.js';

const AGENT = 'agent-squeeze';
const CONV = 'conv-owner';

function seedLine(id: string, words: string, hoursAgo: number): { sourceId: string } {
  mockDb.current!.prepare(
    `INSERT INTO messages (id, agent_id, conversation_id, role, content, created_at) VALUES (?, ?, ?, 'user', ?, ?)`,
  ).run(id, AGENT, CONV, `${words} ${'x'.repeat(240)}`, Date.now() - hoursAgo * 3_600_000);
  return { sourceId: id };
}

function threeDatedLines() {
  const msgHits = [seedLine('m-new', 'newest line', 1), seedLine('m-old', 'oldest line', 30), seedLine('m-mid', 'middle line', 10)];
  return renderRecallLane({
    agentId: AGENT, includeVault: false, excludeIds: new Set(), msgHits, vaultHits: [], alreadyAnsweredAskIds: new Set(),
  })!;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare(
    "INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Squeeze', 'idle', '1970-01-01')",
  ).run(AGENT);
  mockDb.current.prepare(
    `INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at)
     VALUES (?, ?, 'dashboard', NULL, 'owner', datetime('now'))`,
  ).run(CONV, AGENT);
});

describe('a squeezed recall lane', () => {
  it('keeps the two newest lines when only two fit', () => {
    const render = threeDatedLines();
    expect(render.payload!.msgLines).toHaveLength(3);
    const shrunk = truncateRecallLane(render, render.tokens - 1);
    const lines = shrunk.payload!.msgLines;
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('middle line');
    expect(lines[1]).toContain('newest line');
  });

  it('keeps all three when all three fit', () => {
    const render = threeDatedLines();
    expect(truncateRecallLane(render, render.tokens).payload!.msgLines).toHaveLength(3);
  });
});
