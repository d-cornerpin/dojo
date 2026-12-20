// A look's rows are not part of the conversation, so they never move where the conversation in view starts:
// the horizon counts the same rows the tail reader returns.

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
import { getRecentMessages } from '../store.js';
import { freshTailHorizon } from '../tail-horizon.js';
import type { ContextWindowPolicy } from '../budget.js';

const AGENT = 'agent-looks-in-view';
const POLICY = { freshTailCount: 4 } as ContextWindowPolicy;
let n = 0;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Looks In View', 'idle')").run(AGENT);
  n = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** Stores `count` rows of about `tokens` tokens each; returns their ids. */
function store(count: number, tokens: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `m-${++n}`;
    const role = n % 2 ? 'user' : 'assistant';
    insertMessage({ id, agentId: AGENT, role, lane: 'owner', content: `row ${n} for example.com `.padEnd(tokens * 4, 'x'), senderId: role === 'user' ? 'owner' : AGENT, channel: 'dashboard' });
    ids.push(id);
  }
  return ids;
}
function markLook(ids: string[]): void {
  mockDb.current!.prepare(`UPDATE messages SET origin_intent = 'look_work' WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
}
/** The tail read as the assembler does it: the horizon's rows, then its front filter. */
function readTail() {
  const h = freshTailHorizon(AGENT, POLICY, 10_000);
  const rows = getRecentMessages(AGENT, h.requestRows).filter((m) => h.keepFromSeq <= 0 || (m.rowid ?? 0) >= h.keepFromSeq);
  return { h, ids: rows.map((m) => m.id) };
}

describe("a look's rows do not shorten the conversation in view", () => {
  it('look rows after the conversation leave every conversation row in view', () => {
    const talk = store(20, 55);
    markLook(store(30, 1000));
    const { h, ids } = readTail();
    expect(h.unreadRows).toBe(0);
    expect(ids).toEqual(talk);
  });

  it('without looks the token bound still leaves older rows unread', () => {
    store(60, 1000);
    expect(readTail().h.unreadRows).toBeGreaterThan(0);
  });

  it('look rows in the middle are skipped and every conversation row is read', () => {
    const first = store(10, 20);
    const look = store(5, 20);
    markLook(look);
    const last = store(10, 20);
    const { ids } = readTail();
    expect(ids).toEqual([...first, ...last]);
    expect(ids.some((id) => look.includes(id))).toBe(false);
  });
});
