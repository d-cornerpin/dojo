// One index per question on the two busiest tables. `messages` carried `idx_messages_agent_id
// (agent_id)`, which is the leading column of `ix_msg_agent_seq (agent_id, seq)`, and every
// index already ends in the rowid, so the single column answers nothing the pair does not.
// `audit_log` carried `idx_audit_log_agent_id (agent_id)`, the same strict prefix of migration
// 171's `idx_audit_log_agent_created (agent_id, created_at)`. Both cost a write on every row.
//
// The clauses here are the two halves of that claim: the two singles are GONE after a restart,
// and the reads they served still name an index rather than scanning.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-repeated-index');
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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-repeated-index', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogLevel: noop, setLogBroadcast: noop, readLogEntries: () => [],
  };
});

import { runMigrations } from '../migrations.js';

const db = (): Database.Database => mockDb.current!;

const indexesOn = (table: string): string[] =>
  (db().prepare(
    `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
  ).all(table) as Array<{ name: string }>).map(r => r.name);

const plan = (sql: string, ...args: unknown[]): string =>
  (db().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>)
    .map(r => r.detail).join(' | ');

/** An agent-scoped tail read: the shape `memory/`'s reads take, ordered by the rowid alias. */
const TAIL = 'SELECT id FROM messages WHERE agent_id = ? ORDER BY seq';
/** Migration 171's reader, `report/collect.ts`'s `readAudit`. */
const AUDIT = `SELECT action_type, target, result, detail, created_at FROM audit_log
                 WHERE agent_id = ? AND created_at >= ? ORDER BY created_at DESC, id DESC LIMIT 200`;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('the single-column indexes on the two busiest tables are gone', () => {
  it('a restart does not bring them back', async () => {
    await runMigrations();
    await runMigrations();

    expect(indexesOn('messages')).not.toContain('idx_messages_agent_id');
    expect(indexesOn('audit_log')).not.toContain('idx_audit_log_agent_id');
    // The indexes that serve the reads are still there, so the absence above is not a wipe.
    expect(indexesOn('messages')).toContain('ix_msg_agent_seq');
    expect(indexesOn('audit_log')).toContain('idx_audit_log_agent_created');
  });

  it('the reads they served still name an index', async () => {
    await runMigrations();

    expect(plan(TAIL, 'agent-a')).toMatch(/USING INDEX/);
    expect(plan(TAIL, 'agent-a')).not.toMatch(/SCAN messages/);
    expect(plan(AUDIT, 'agent-a', '2026-01-01 00:00:00')).toMatch(/USING INDEX/);
    expect(plan(AUDIT, 'agent-a', '2026-01-01 00:00:00')).not.toMatch(/SCAN audit_log/);
  });
});
