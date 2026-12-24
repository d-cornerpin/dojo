// A `since` or `before` the agent gives recall_recent_thread and history_search is read by the one reader of a
// model's time: with a zone it is that instant, without one it is the Mac's clock, and an unreadable one is refused.
process.env.TZ = 'America/Los_Angeles';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
  closeDb: () => { /* not exercised */ },
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { recallHandlers } from '../../agent/tools/cat/recall.js';

const A = 'agent-since';
let image: Buffer | null = null;

beforeEach(() => {
  if (!image) { const s = new Database(':memory:'); mockDb.current = s; runMigrations(); image = s.serialize(); s.close(); }
  mockDb.current = new Database(image);
  const db = mockDb.current;
  db.prepare(`INSERT INTO agents (id, name, status, created_at) VALUES (?, 'A', 'idle', datetime('now'))`).run(A);
  const alpha = insertMessage({ agentId: A, role: 'user', lane: 'owner', senderId: 'owner', content: 'alpha-first', turnNumber: 1 });
  const bravo = insertMessage({ agentId: A, role: 'user', lane: 'owner', senderId: 'owner', content: 'bravo-second', turnNumber: 2 });
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(Date.parse('2026-10-01T12:00:00Z'), alpha.id);
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(Date.parse('2026-10-01T17:00:00Z'), bravo.id);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const call = (tool: 'recall_recent_thread' | 'history_search', args: Record<string, unknown>) =>
  recallHandlers[tool]({ agentId: A, name: tool, args, callId: 'c1', toolCall: { id: 'c1', name: tool, arguments: args } });
const recall = async (since: string): Promise<string> => (await call('recall_recent_thread', { scope: 'all', since })).content;

describe('recall `since` reads the zone, not a dropped offset', () => {
  it('a -07:00 since is 16:00 UTC: the 17:00 row is kept, the 12:00 row dropped', async () => {
    const out = await recall('2026-10-01T09:00:00-07:00');
    expect(out).toContain('bravo-second');
    expect(out).not.toContain('alpha-first');
  });

  it('a +02:00 since of 19:00 is 17:00 UTC: the >= boundary keeps the 17:00 row', async () => {
    const out = await recall('2026-10-01T19:00:00+02:00');
    expect(out).toContain('bravo-second');
  });

  it('a +02:00 since of 09:00 is 07:00 UTC: keeps both rows (control)', async () => {
    const out = await recall('2026-10-01T09:00:00+02:00');
    expect(out).toContain('alpha-first');
    expect(out).toContain('bravo-second');
  });

  it('a Z since of 12:00 UTC: keeps both rows (control)', async () => {
    const out = await recall('2026-10-01T12:00:00Z');
    expect(out).toContain('alpha-first');
    expect(out).toContain('bravo-second');
  });
});

describe('a time without a zone is the Mac\'s clock', () => {
  // The rows stand at 05:00 and 10:00 in Los Angeles.
  it('recall since 09:00 drops the 05:00 row and keeps the 10:00 row', async () => {
    const out = await recall('2026-10-01T09:00:00');
    expect(out).toContain('bravo-second');
    expect(out).not.toContain('alpha-first');
  });

  it('history_search since and before 09:00 split the same two rows', async () => {
    // The searched word itself is printed between highlight marks, so the hit is known by the word after it.
    const hits = async (pattern: string, range: Record<string, string>): Promise<string> => (await call('history_search', { pattern, ...range })).content;
    expect(await hits('alpha', { since: '2026-10-01T09:00:00' })).not.toContain('-first');
    expect(await hits('bravo', { since: '2026-10-01T09:00:00' })).toContain('-second');
    expect(await hits('alpha', { before: '2026-10-01T09:00:00' })).toContain('-first');
    expect(await hits('bravo', { before: '2026-10-01T09:00:00' })).not.toContain('-second');
  });

  it('an unreadable time is refused with its reason by both tools', async () => {
    const recalled = await call('recall_recent_thread', { since: 'yesterday' });
    expect(recalled.isError).toBe(true);
    for (const out of [recalled, await call('history_search', { pattern: 'alpha', before: 'yesterday' })]) {
      expect(out.content).toContain('"yesterday" cannot be read as a date');
    }
  });
});
