// A reset that did not hold must not stay a green tick.
//
// The frequent sweep resets an agent that has sat in `error` for 30 minutes and records the reset as
// `success`. Nobody looks again: an agent that fails every time is reset every 30 minutes, each time
// a success. This marks the previous reset of that agent as `still there` once it is back in error.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-still-there-test', 'dojo.db'),
  };
});
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({ notifyPrimaryOfInjury: vi.fn(async () => undefined), handleMessage: vi.fn(async () => undefined) }),
}));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { runFrequentAutoFixes } from '../auto-fix.js';

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  db.prepare(
    `INSERT INTO agents (id, name, status, last_error, last_error_at, recovery_attempts, updated_at)
     VALUES ('fell-back', 'FellBack', 'error', 'boom: network reset', datetime('now', '-40 minutes'), 0, datetime('now', '-40 minutes'))`,
  ).run();
  db.prepare(
    `INSERT INTO agents (id, name, status, last_error, last_error_at, recovery_attempts, updated_at)
     VALUES ('left-alone', 'LeftAlone', 'idle', '', NULL, 0, datetime('now', '-5 hours'))`,
  ).run();
  const act = db.prepare(
    `INSERT INTO healer_actions (id, category, description, action_taken, result, agent_id, created_at)
     VALUES (?, 'frequent_autofix', 'earlier reset', ?, 'success', ?, datetime('now', '-50 minutes'))`,
  );
  act.run('act-fell-back', 'auto_reset_status', 'fell-back');
  act.run('act-left-alone', 'auto_reset_status', 'left-alone');
});
afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); mockDb.current = null; });

const resultOf = (id: string): string | null => (mockDb.current!.prepare('SELECT result FROM healer_actions WHERE id = ?').get(id) as { result: string | null }).result;
const rowsOf = (agentId: string): Array<{ id: string; result: string }> =>
  mockDb.current!.prepare('SELECT id, result FROM healer_actions WHERE agent_id = ? ORDER BY created_at').all(agentId) as Array<{ id: string; result: string }>;

describe('a reset that did not hold says so', () => {
  it('an agent back in error has its last reset marked still there; an idle agent keeps its success', () => {
    runFrequentAutoFixes();

    expect(resultOf('act-fell-back'), 'the reset that did not hold is no longer a success').toBe('still there');
    expect(resultOf('act-left-alone'), 'an agent that never fell back keeps its success').toBe('success');

    const fellBack = rowsOf('fell-back');
    expect(fellBack.map((r) => r.result), 'one new success sits beside the marked one').toEqual(['still there', 'success']);
  });

  it("the daily cycle's own reset row is marked the same way", () => {
    mockDb.current!.prepare(`DELETE FROM healer_actions WHERE agent_id = 'fell-back'`).run();
    mockDb.current!.prepare(
      `INSERT INTO healer_actions (id, category, description, action_taken, result, agent_id, created_at)
       VALUES ('act-daily', 'AGENT_ERROR', 'earlier reset', 'AGENT_ERROR', 'success', 'fell-back', datetime('now', '-50 minutes'))`,
    ).run();

    runFrequentAutoFixes();

    expect(resultOf('act-daily')).toBe('still there');
  });

  it('only the newest reset can turn to still there, however many sweeps run', () => {
    const db = mockDb.current!;
    db.prepare(`DELETE FROM healer_actions WHERE agent_id = 'fell-back'`).run();
    db.prepare(`UPDATE agents SET updated_at = datetime('now', '-10 minutes'), last_error_at = datetime('now', '-10 minutes') WHERE id = 'fell-back'`).run();
    const act = db.prepare(
      `INSERT INTO healer_actions (id, category, description, action_taken, result, agent_id, created_at)
       VALUES (?, 'frequent_autofix', 'earlier reset', 'auto_reset_status', 'success', 'fell-back', datetime('now', ?))`,
    );
    act.run('act-newest', '-15 minutes');
    act.run('act-older', '-25 minutes');

    runFrequentAutoFixes();
    runFrequentAutoFixes();

    expect(resultOf('act-newest')).toBe('still there');
    expect(resultOf('act-older'), 'an older reset is never touched').toBe('success');
  });

  it('a reset that held for days is not marked when an unrelated error comes later', () => {
    const db = mockDb.current!;
    db.prepare(`DELETE FROM healer_actions WHERE agent_id = 'fell-back'`).run();
    db.prepare(
      `INSERT INTO healer_actions (id, category, description, action_taken, result, agent_id, created_at)
       VALUES ('act-held', 'frequent_autofix', 'old reset', 'auto_reset_status', 'success', 'fell-back', datetime('now', '-3 days'))`,
    ).run();

    runFrequentAutoFixes();

    expect(resultOf('act-held')).toBe('success');
  });
});
