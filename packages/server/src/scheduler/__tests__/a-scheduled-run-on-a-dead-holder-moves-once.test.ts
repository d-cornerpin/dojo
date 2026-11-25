// A scheduled run whose holder has ended moves once, to the nearest living agent that made it (else the main
// agent): the row's holder is rewritten, so the next run fires on the live one, and the move is on the record.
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
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => { /* no-op */ } }) }));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: () => 'notice-id' }));
vi.mock('../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../memory/message-store.js')>()),
  insertEngineEventIfAbsent: () => null,
}));
vi.mock('../../config/platform.js', () => ({
  getPrimaryAgentId: () => 'primary',
  getPMAgentId: () => 'pm',
  getOwnerName: () => 'the owner',
  isPMAgent: (id: string) => id === 'pm',
  isPrimaryAgent: (id: string) => id === 'primary',
}));

import { checkScheduledTasks } from '../runner.js';
import { createWorkTable, seedTrackerTask } from '../../work/__tests__/work-fixture.js';

function applySchema(db: Database.Database): void {
  createWorkTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY, name TEXT, status TEXT, parent_agent TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT
    );
  `);
  db.prepare("INSERT INTO agents (id, name, status) VALUES ('primary', 'Main', 'idle')").run();
  db.prepare("INSERT INTO agents (id, name, status) VALUES ('gone-worker', 'Gone', 'terminated')").run();
  db.prepare("INSERT INTO agents (id, name, status) VALUES ('live-worker', 'Live', 'idle')").run();
  db.prepare("INSERT INTO agents (id, name, status, parent_agent) VALUES ('gone-helper', 'Gone Helper', 'terminated', 'live-worker')").run();
}

const dueTask = (id: string, agentId: string): void => {
  seedTrackerTask(mockDb.current!, {
    id, title: 'a scheduled job', description: 'do it', status: 'on_deck', agentId,
    schedule_status: 'waiting', is_paused: 0, next_run_at: Date.now() - 5_000,
  });
};

const moves = (taskId: string) => (mockDb.current!.prepare(
  `SELECT actor, payload FROM work_events WHERE work_id = ? AND kind = 'audit' ORDER BY id`,
).all(taskId) as Array<{ actor: string; payload: string }>)
  .map((r) => ({ actor: r.actor, ...(JSON.parse(r.payload) as Record<string, string>) }))
  .filter((p) => p.entry_kind === 'reassignment');

const holder = (taskId: string): string => (mockDb.current!.prepare('SELECT agent_id FROM work WHERE id = ?').get(taskId) as { agent_id: string }).agent_id;

const fired = (taskId: string): number => (mockDb.current!.prepare(
  `SELECT COUNT(*) AS n FROM work WHERE kind = 'occurrence' AND parent_id = ?`,
).get(taskId) as { n: number }).n;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  applySchema(mockDb.current);
});

describe('a scheduled run on a dead holder moves once', () => {
  it('records the cause, the fire, the old holder and the new one', async () => {
    dueTask('sched-0001', 'gone-worker');
    await checkScheduledTasks();
    expect(fired('sched-0001'), 'control: the occurrence did fire').toBe(1);
    const recorded = moves('sched-0001');
    expect(recorded, 'the fire happened and the move is on the record, once').toHaveLength(1);
    expect(recorded[0]!.reason).toContain('scheduler fire #1');
    expect(recorded[0]!.reason).toContain('cause=assignee_gone');
    expect(recorded[0]!.action_taken).toContain('gone-worker');
    expect(recorded[0]!.action_taken).toContain('primary');
    expect(holder('sched-0001'), 'the row now names the live holder, so the next fire does not move it again').toBe('primary');
  });

  it('a dead helper\'s run goes to the living agent that made it', async () => {
    dueTask('sched-0003', 'gone-helper');
    await checkScheduledTasks();
    expect(holder('sched-0003')).toBe('live-worker');
    expect(moves('sched-0003')).toHaveLength(1);
  });

  it('CONTROL: a fire on a live assignee records no move', async () => {
    dueTask('sched-0002', 'live-worker');
    await checkScheduledTasks();
    expect(fired('sched-0002'), 'control: the occurrence did fire').toBe(1);
    expect(moves('sched-0002')).toEqual([]);
  });
});
