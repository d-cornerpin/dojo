// A `done` work row may not silently lose its evidence: deleting the delivery it
// names is refused whatever the foreign_keys pragma; unguarded deletes still pass.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-m151-test', 'dojo.db'),
  };
});

import { readMigrationFile, runMigrations } from '../migrations.js';
import { applyChainUpTo } from './helpers/apply-chain.js';

const AGENT = 'courier';

// A delivery row, minimally.
function seedDelivery(id: string): string {
  mockDb.current!.prepare(
    `INSERT INTO deliveries (id, agent_id, tool, channel, outcome)
     VALUES (?, ?, 'dashboard', 'dashboard', 'delivered')`,
  ).run(id, AGENT);
  return id;
}

// A work row in `state` pointing at `deliveryId`; raw SQL builds shapes `transition()` would refuse.
function seedWork(id: string, state: string, deliveryId: string | null): string {
  mockDb.current!.prepare(
    `INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id,
                       state, intent, wakes, closes_thread, title, result_delivery_id,
                       closed_at, opened_at, updated_at, provenance)
     VALUES (?, 'ask', ?, 'owner', 'owner', 'ask', ?, ?, 'ask', 0, 0, 'a question', ?,
             CASE WHEN ? IN ('done','failed','abandoned') THEN 1700000000000 ELSE NULL END,
             1700000000000, 1700000000000, 'live')`,
  ).run(id, AGENT, id, state, deliveryId, state);
  return id;
}

beforeEach(() => {
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
  db.prepare(
    `INSERT INTO agents (id, name, status, session_started_at)
     VALUES (?, 'Courier', 'idle', '1970-01-01')`,
  ).run(AGENT);
  // OFF on purpose: the state raw sqlite3 clients and the migration chain run in.
  db.pragma('foreign_keys = OFF');
});

describe('the delivery-evidence guard: a done row cannot silently lose its receipt', () => {
  it('POSITIVE: deleting the delivery a DONE row names is REFUSED, with foreign_keys OFF', () => {
    const d = seedDelivery('d-done');
    seedWork('w-done', 'done', d);

    expect(() => mockDb.current!.prepare('DELETE FROM deliveries WHERE id = ?').run(d))
      .toThrow(/evidence of a done work row/i);
    expect(
      (mockDb.current!.prepare('SELECT count(*) AS n FROM deliveries WHERE id = ?').get(d) as { n: number }).n,
    ).toBe(1);
  });

  it('POSITIVE: refused with foreign_keys ON too — and the refusal is the TRIGGER, named', () => {
    mockDb.current!.pragma('foreign_keys = ON');
    const d = seedDelivery('d-done-fk');
    seedWork('w-done-fk', 'done', d);
    // The message is asserted: with the pragma on an FK alone says only "FOREIGN KEY constraint failed".
    expect(() => mockDb.current!.prepare('DELETE FROM deliveries WHERE id = ?').run(d))
      .toThrow(/evidence of a done work row/i);
  });

  it('NEGATIVE CONTROL: a delivery NO work row names still deletes freely', () => {
    const d = seedDelivery('d-loose');
    mockDb.current!.prepare('DELETE FROM deliveries WHERE id = ?').run(d);
    expect(
      (mockDb.current!.prepare('SELECT count(*) AS n FROM deliveries WHERE id = ?').get(d) as { n: number }).n,
    ).toBe(0);
  });

  it('NEGATIVE CONTROL: a delivery a NON-DONE row names still deletes freely', () => {
    const d = seedDelivery('d-claimed');
    seedWork('w-claimed', 'claimed', d);
    mockDb.current!.prepare('DELETE FROM deliveries WHERE id = ?').run(d);
    expect(
      (mockDb.current!.prepare('SELECT count(*) AS n FROM deliveries WHERE id = ?').get(d) as { n: number }).n,
    ).toBe(0);
  });

  it('NEGATIVE CONTROL: a bulk delete that touches ONE protected row takes none of them', () => {
    // A statement-level ABORT: one protected row makes the whole bulk delete remove nothing.
    const a = seedDelivery('d-bulk-a');
    const b = seedDelivery('d-bulk-b');
    seedWork('w-bulk', 'done', b);
    expect(() => mockDb.current!.prepare('DELETE FROM deliveries WHERE agent_id = ?').run(AGENT))
      .toThrow(/evidence of a done work row/i);
    expect(
      (mockDb.current!.prepare('SELECT count(*) AS n FROM deliveries WHERE id IN (?, ?)').get(a, b) as { n: number }).n,
    ).toBe(2);
  });

  it('THE MIGRATION DOES NOT ABORT ON A BODY THAT ALREADY CARRIES ORPHANS', () => {
    // A BEFORE DELETE trigger checks nothing at insert time, so rows already orphaned still take the chain.
    const db = new Database(':memory:');
    mockDb.current = db;
    applyChainUpTo(db, '150_token_count_canonical.sql');
    db.prepare(
      `INSERT INTO agents (id, name, status, session_started_at)
       VALUES (?, 'Courier', 'idle', '1970-01-01')`,
    ).run(AGENT);
    expect(() => seedWork('w-orphan', 'done', 'gone-delivery')).not.toThrow();
    expect(() => db.exec(readMigrationFile('151_delivery_evidence_guard.sql'))).not.toThrow();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'deliveries_done_evidence_no_delete'").get()).toBeDefined();
    expect(
      (db.prepare(
        `SELECT count(*) AS n FROM work w WHERE w.state = 'done' AND w.result_delivery_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.id = w.result_delivery_id)`,
      ).get() as { n: number }).n,
    ).toBe(1);
  });
});
