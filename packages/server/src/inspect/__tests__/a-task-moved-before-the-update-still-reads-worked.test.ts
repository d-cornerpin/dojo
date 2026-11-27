// A task move recorded before the update carries no turn number; it still counts as "worked" for the turn whose
// time it falls in, and a move that names its turn counts only for that turn.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { servedBy } from '../../work/task-turns.js';
import { appendWorkEvent } from '../../work/store.js';
import { at, sqlTime, T0 } from './seed.js';

const WORKER = 'agent-worker';
const TASK = 'task-w-0000-1111-2222-333344445555';
const worked = (turn: number): boolean => servedBy(WORKER, turn).some((s) => s.id === TASK && s.how === 'worked');

beforeEach(() => {
  const db = new Database(':memory:');
  h.db = db;
  runMigrations();
  db.prepare("INSERT INTO agents (id, name, classification) VALUES (?, 'worker', 'apprentice')").run(WORKER);
  db.prepare(`INSERT INTO work (id, kind, agent_id, assignee_agent, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
    VALUES (?, 'task', ?, ?, 'owner', 'tracker', 'root-x', 'claimed', 'DO', 1, 0, 'sort the inbox', ?, ?)`).run(TASK, WORKER, WORKER, T0, T0);
  const turn = db.prepare('INSERT INTO turns (agent_id, turn_number, kind, started_at, ended_at, exit_reason, answered, effectful_calls) VALUES (?, ?, ?, ?, ?, ?, 1, 1)');
  turn.run(WORKER, 7, 'conv', sqlTime(at(1)), sqlTime(at(3)), 'answered');
  turn.run(WORKER, 8, 'conv', sqlTime(at(10)), sqlTime(at(14)), 'answered');
});

describe('a task moved before the update still reads worked', () => {
  it('a move with no turn number counts for the turn whose time it falls in, and for no other', () => {
    appendWorkEvent(TASK, 'transition', WORKER, { from: 'open', to: 'claimed', reason: 'taking it' }, at(12));
    expect(worked(8)).toBe(true);
    expect(worked(7)).toBe(false);
  });

  it('a move that names its turn counts only for that turn, wherever its time falls', () => {
    appendWorkEvent(TASK, 'transition', WORKER, { from: 'open', to: 'claimed', reason: 'taking it', turn_number: 7 }, at(12));
    expect(worked(7)).toBe(true);
    expect(worked(8)).toBe(false);
  });
});
