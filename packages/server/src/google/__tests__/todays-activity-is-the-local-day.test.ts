// "Today: N reads, N writes" counts from local midnight, for Google and Microsoft alike.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import Database from 'better-sqlite3';

const db = new Database(':memory:');
vi.mock('../../db/connection.js', () => ({ getDb: () => db }));

const { getTodayActivityCounts } = await import('../activity-log.js');
const { getTodayMsActivityCounts } = await import('../../microsoft/activity-log.js');

const stamp = (expr: string) => (db.prepare(`SELECT ${expr} AS t`).get() as { t: string }).t;

beforeEach(() => {
  for (const table of ['google_activity', 'microsoft_activity']) {
    db.exec(`DROP TABLE IF EXISTS ${table}; CREATE TABLE ${table} (action_type TEXT, created_at TEXT)`);
    const add = db.prepare(`INSERT INTO ${table} VALUES (?, ?)`);
    add.run('read', stamp("datetime('now','localtime','start of day','utc')"));
    add.run('write', stamp("datetime('now','localtime','start of day','utc','-1 second')"));
  }
});
afterAll(() => db.close());

describe("today's activity counts", () => {
  it('count what happened since local midnight and nothing before it', () => {
    expect(getTodayActivityCounts()).toEqual({ reads: 1, writes: 0 });
    expect(getTodayMsActivityCounts()).toEqual({ reads: 1, writes: 0 });
  });
});
