// Proves that an engine-coerced reply (a spin brake) is a status update, not a delivery:
// a 'brake' outcome stamps activity and must never mark the work answered or finished.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));
import { stampTasksAtTurnFinalize } from '../task-stamps.js';

import { createWorkTable, seedTrackerTask, ms } from '../../work/__tests__/work-fixture.js';
import { stampColumns } from '../../work/tracker-view.js';

const AGENT = 'agent-alpha';
const TURN = 4242;

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE turn_artifacts (agent_id TEXT, turn_number INTEGER, kind TEXT, path TEXT, payload_json TEXT, delivered_at TEXT);
    CREATE TABLE deliveries (id TEXT, agent_id TEXT, turn_number INTEGER, tool TEXT, channel TEXT, outcome TEXT, message_id TEXT,
      created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE turns (agent_id TEXT, turn_number INTEGER, root_kind TEXT, root_id TEXT, started_at TEXT, ended_at TEXT);
    CREATE TABLE messages (id TEXT, task_id TEXT, run_id TEXT, root_kind TEXT, root_id TEXT, a2a_thread_id TEXT);
  `);
  createWorkTable(db);
  seedTrackerTask(db, {
    id: 't-braked', agentId: AGENT, title: 'The work the user is waiting for',
    origin_turn: TURN, updated_at: ms('2026-07-28 07:00:00'),
  });
  // Real receipts for this turn: only the coerced reply keeps them from answering it.
  db.prepare(`INSERT INTO deliveries (agent_id, turn_number, channel, outcome) VALUES (?, ?, 'imessage', 'delivered')`).run(AGENT, TURN);
  db.prepare(
    `INSERT INTO turn_artifacts VALUES (?, ?, 'file', '/tmp/report.md', NULL, '2026-07-28 08:00:00')`,
  ).run(AGENT, TURN);
  mockDb.current = db;
});

const ticket = () =>
  mockDb.current!.prepare(
    // Read through the shared stamp projection, the way production reads it.
    `SELECT w.id AS id, ${stampColumns('w')} FROM work w WHERE w.id = 't-braked'`,
  ).get() as Record<string, unknown>;

// Stamps against a real DB: a braked turn records activity, never an answer.
describe('a spin-braked (engine-coerced) reply is STATUS, never a delivery', () => {
  it("outcome 'brake' records ACTIVITY but never an ANSWER stamp", () => {
    stampTasksAtTurnFinalize({
      agentId: AGENT, turnNumber: TURN, outcome: 'brake',
      answerMessageId: 'msg-the-coerced-reply', 
      convKey: null, servedTaskId: null,
    });
    const t = ticket();
    expect(t.last_activity_turn).toBe(TURN);
    expect(t.last_activity_outcome).toBe('brake');
    // Nothing counts as an answer, even with a real reply id passed for this turn.
    expect(t.last_answered_turn).toBeNull();
    expect(t.last_answered_at).toBeNull();
  });

  // A real handover may be recorded, yet the finished-work predicate stays false.
  it('a braked turn can record a handover receipt but can NEVER satisfy the finished-work predicate', () => {
    stampTasksAtTurnFinalize({
      agentId: AGENT, turnNumber: TURN, outcome: 'brake',
      answerMessageId: 'msg-the-coerced-reply', 
      convKey: null, servedTaskId: null,
    });
    const t = ticket();
    // The receipt is recorded (honest: a real delivery row exists for the turn).
    expect(t.last_delivery_summary).not.toBeNull();
    // The finished-work predicate the close-out gate uses is still FALSE.
    const enginesaysFinished = t.last_answered_turn !== null && !!t.last_delivery_summary;
    expect(enginesaysFinished).toBe(false);
  });

  it("the SAME turn under outcome 'answered' does stamp — so the brake is what withholds it", () => {
    stampTasksAtTurnFinalize({
      agentId: AGENT, turnNumber: TURN, outcome: 'answered',
      answerMessageId: 'msg-a-real-answer', 
      convKey: null, servedTaskId: null,
    });
    const t = ticket();
    expect(t.last_answered_turn).toBe(TURN);
    expect(String(t.last_delivery_summary)).toContain('imessage');
  });

  it('a brake NEVER erases an earlier honest delivery stamp (COALESCE, not overwrite)', () => {
    stampTasksAtTurnFinalize({
      agentId: AGENT, turnNumber: TURN, outcome: 'answered',
      answerMessageId: 'msg-a-real-answer', 
      convKey: null, servedTaskId: null,
    });
    stampTasksAtTurnFinalize({
      agentId: AGENT, turnNumber: TURN + 1, outcome: 'brake',
      answerMessageId: 'msg-the-coerced-reply', 
      // TURN+1 misses origin_turn, so only servedTaskId ties the stamp to the work.
      convKey: null, servedTaskId: 't-braked',
    });
    const t = ticket();
    expect(t.last_answered_turn).toBe(TURN);
    expect(t.last_activity_outcome).toBe('brake');
  });
});
