// A look's rows are never summarised by design, so a summarised span that holds a look leaves no row stranded.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { createLeafSummary } from '../dag.js';
import { rowsStrandedBelowBoundary } from '../tail-horizon.js';

const AGENT = 'agent-looks-below-summaries';
let n = 0;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Looks Below Summaries', 'idle')").run(AGENT);
  n = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

function store(count: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `m-${++n}`;
    const role = n % 2 ? 'user' : 'assistant';
    insertMessage({ id, agentId: AGENT, role, lane: 'owner', content: `row ${n} about example.com`, senderId: role === 'user' ? 'owner' : AGENT, channel: 'dashboard' });
    ids.push(id);
  }
  return ids;
}
function markLook(ids: string[]): void {
  mockDb.current!.prepare(`UPDATE messages SET origin_intent = 'look_work' WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
}

/** Four conversation rows, three middle rows of which `looks` are a look's, four more, one newest; one summary
 *  over the eight conversation rows. */
function strandedWith(looks: number): number {
  const before = store(4);
  const middle = store(3);
  markLook(middle.slice(0, looks));
  const after = store(4);
  store(1);
  createLeafSummary(AGENT, 'A summary of the talk.', 10, [...before, ...after], '2026-01-01 00:00:00', '2026-01-01 00:10:00');
  return rowsStrandedBelowBoundary(AGENT, 1).stranded;
}

describe("a look's rows are not counted as left below the summaries", () => {
  it('a summarised span that holds a look strands no row', () => {
    expect(strandedWith(3)).toBe(0);
  });

  it('a conversation row left without a summary is still counted', () => {
    expect(strandedWith(2)).toBe(1);
  });
});
