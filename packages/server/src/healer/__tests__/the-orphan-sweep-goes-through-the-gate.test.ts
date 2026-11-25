// The healer's orphan sweep moves a task off its ended assignee through the gate's writer and files the record
// every move files: the cause, the door, from whom and to whom; a second pass files no second record.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* no-op */ } }));

import { runAutoFixes } from '../auto-fix.js';
import { createWorkTable, seedTrackerTask } from '../../work/__tests__/work-fixture.js';

const DEAD = 'terminated-agent';

beforeEach(() => {
  const db = new Database(':memory:');
  createWorkTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY, name TEXT, status TEXT, parent_agent TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS healer_actions (
      id TEXT PRIMARY KEY, diagnostic_id TEXT, category TEXT, description TEXT,
      agent_id TEXT, action_taken TEXT, result TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  db.prepare("INSERT INTO agents (id, name, status) VALUES ('maker', 'Maker', 'idle')").run();
  db.prepare("INSERT INTO agents (id, name, status, parent_agent) VALUES (?, 'Gone', 'terminated', 'maker')").run(DEAD);
  mockDb.current = db;
});

const moves = (taskId: string) => (mockDb.current!.prepare(
  `SELECT actor, payload FROM work_events WHERE work_id = ? AND kind = 'audit' ORDER BY id`,
).all(taskId) as Array<{ actor: string; payload: string }>)
  .map((r) => ({ actor: r.actor, ...(JSON.parse(r.payload) as Record<string, string>) }))
  .filter((p) => p.entry_kind === 'reassignment');

describe('the orphan sweep leaves the record every move leaves', () => {
  it('records the cause, the door, the old holder and the living new one', () => {
    seedTrackerTask(mockDb.current!, { id: 'orph-0001', title: 'a job whose owner is gone', status: 'in_progress', agentId: DEAD });
    runAutoFixes('diag-1', [{ code: 'ORPHANED_TASK', severity: 'critical', message: '', detail: '' } as never]);
    const row = mockDb.current!.prepare('SELECT assignee_agent FROM work WHERE id = ?').get('orph-0001') as { assignee_agent: string | null };
    expect(row.assignee_agent).toBe('maker');
    const recorded = moves('orph-0001');
    expect(recorded, 'exactly one move on the record').toHaveLength(1);
    expect(recorded[0]!.reason).toContain('cause=assignee_gone');
    expect(recorded[0]!.reason).toContain('healer orphan sweep');
    expect(recorded[0]!.action_taken).toContain(DEAD);
    expect(recorded[0]!.action_taken).toContain('maker');
  });

  it('a second pass does not file a second record for the same move', () => {
    seedTrackerTask(mockDb.current!, { id: 'orph-0001', title: 'a job whose owner is gone', status: 'in_progress', agentId: DEAD });
    const item = { code: 'ORPHANED_TASK', severity: 'critical', message: '', detail: '' } as never;
    runAutoFixes('diag-1', [item]);
    runAutoFixes('diag-2', [item]);
    expect(moves('orph-0001')).toHaveLength(1);
  });
});
