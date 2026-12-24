// `work_events.kind` has ONE list: `work/event-kinds.ts`, and the CHECK the migrated database
// carries admits exactly it. A kind added to one without the other fails here.

import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import { WORK_EVENT_KINDS } from '../event-kinds.js';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-event-kinds', 'dojo.db'),
  };
});

const { runMigrations } = await import('../../db/migrations.js');

const sorted = (xs: Iterable<string>): string[] => [...xs].sort();

describe('the declared kinds and the database CHECK are the same list', () => {
  it('the migrated table admits exactly WORK_EVENT_KINDS', () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    const { sql } = mockDb.current.prepare("SELECT sql FROM sqlite_master WHERE name = 'work_events'")
      .get() as { sql: string };
    const check = /CHECK\s*\(\s*kind\s+IN\s*\(([\s\S]*?)\)\s*\)/i.exec(sql);
    expect(check, 'work_events carries no CHECK on kind').not.toBeNull();
    expect(sorted([...check![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]))).toEqual(sorted(WORK_EVENT_KINDS));
  });
});

describe('the list itself', () => {
  it('is sorted, unique, and 34 values', () => {
    expect([...WORK_EVENT_KINDS]).toEqual(sorted(WORK_EVENT_KINDS));
    expect(new Set(WORK_EVENT_KINDS).size).toBe(WORK_EVENT_KINDS.length);
    expect(WORK_EVENT_KINDS.length).toBe(34);
  });
});
