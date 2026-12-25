// ════════════════════════════════════════════════════════════════════════════════════════
// WHERE A `work_events` ORPHAN CAN COME FROM.
//
// `work_events.work_id` is `TEXT NOT NULL REFERENCES work(id)`, so with `foreign_keys` on, SQLite refuses
// both orphan-minting moves before any application code is asked: a check at the write seam could never
// fire. The precondition for an orphan is a connection with the guard off. This file holds both halves:
// refused with the pragma on, minted with it off.
//
// All agents and rows below are fictional.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-orphan-precondition');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-orphan-precondition', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogBroadcast: noop, readLogEntries: () => [],
  };
});

import { runMigrations } from '../migrations.js';

const db = (): Database.Database => mockDb.current!;
const NOW = 1_790_000_000_000;

const n = (sql: string, ...args: unknown[]): number =>
  (db().prepare(sql).get(...args) as { n: number }).n;

const seedWorkRow = (id: string): void => {
  db().prepare(`
    INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent,
                      wakes, closes_thread, title, opened_at, updated_at, sequence)
    VALUES (?, 'task', 'a-fictional-agent', 'owner', 'legacy', 'legacy', 'open', 'FYI', 0, 0,
            'a chore', ?, ?, 0)
  `).run(id, NOW, NOW);
};
const seedEvent = (workId: string): void => {
  db().prepare(`INSERT INTO work_events (work_id, kind, payload, actor, created_at)
                VALUES (?, 'opened', '{}', 'owner', ?)`).run(workId, NOW);
};
/** The thing the whole item is about: an event whose work row does not exist. */
const orphanCount = (): number => n(
  'SELECT COUNT(*) AS n FROM work_events WHERE NOT EXISTS (SELECT 1 FROM work w WHERE w.id = work_events.work_id)',
);

beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  await runMigrations();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

// ── CLAUSE B1: THE DATABASE ALREADY REFUSES BOTH DIRECTIONS ──────────────────────────────

describe('CLAUSE B1 — with the guard ON, no path can mint an orphan', () => {
  beforeEach(() => {
    db().pragma('foreign_keys = ON');
    expect(db().pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('the declared foreign key is still there, and still NOT the cascading kind', () => {
    const fk = (db().prepare('PRAGMA foreign_key_list("work_events")').all() as
      Array<{ table: string; from: string; on_delete: string }>).find(f => f.table === 'work');
    expect(fk).toBeDefined();
    expect(fk!.from).toBe('work_id');
    // NO ACTION is why the refusal below is a refusal and not a silent cascade.
    expect(fk!.on_delete).toBe('NO ACTION');
  });

  it('⚠ INSERTING an event for a work row that does not exist is REFUSED', () => {
    expect(() => seedEvent('no-such-work')).toThrow(/FOREIGN KEY constraint failed/);
    expect(orphanCount()).toBe(0);
  });

  it('⚠ DELETING a work row out from under its event is REFUSED', () => {
    seedWorkRow('w1');
    seedEvent('w1');

    expect(() => db().prepare('DELETE FROM work WHERE id = ?').run('w1'))
      .toThrow(/FOREIGN KEY constraint failed/);

    expect(n('SELECT COUNT(*) AS n FROM work WHERE id = ?', 'w1')).toBe(1);
    expect(orphanCount()).toBe(0);
  });
});

describe('CLAUSE B1 negative control — with the guard OFF, both moves succeed', () => {
  // This is what makes the clause above a measurement rather than an assumption: the guarantee
  // rests on the pragma, and this proves what the pragma is worth by taking it away.
  beforeEach(() => {
    db().pragma('foreign_keys = OFF');
    expect(db().pragma('foreign_keys', { simple: true })).toBe(0);
  });

  it('the INSERT lands, and the row is an orphan the moment it exists', () => {
    seedEvent('no-such-work');
    expect(orphanCount()).toBe(1);
  });

  it('the DELETE lands, and strands the event — the 481 rows’ shape exactly', () => {
    seedWorkRow('w1');
    seedEvent('w1');
    expect(orphanCount()).toBe(0);

    db().prepare('DELETE FROM work WHERE id = ?').run('w1');

    expect(orphanCount()).toBe(1);
  });
});
