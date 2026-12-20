// Every piece of work an agent did in the last 7 days that the owner did not start himself
// (not from the dashboard, not by voice), newest first, each row saying when it ran, which
// agent ran it, what started it, and how it ended. Facts only: the reader never selects
// message text or tool arguments, so a private word can never reach this page.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown, file: '' }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => h.file,
}));

import { runMigrations } from '../../db/migrations.js';
import { unattendedWork } from '../unattended.js';
import { at, sqlTime } from './seed.js';

const WORKER = 'agent-worker';
let db: Database.Database;

interface TurnSeed {
  turnNumber: number;
  kind?: string | null;
  rootKind?: string | null;
  rootId?: string | null;
  sourceMessageId?: string | null;
  startedAt?: number;
  /** null leaves the turn open, which reads `still running`. */
  exit?: string | null;
  answered?: number;
  effectful?: number;
}

function turn(s: TurnSeed): void {
  const started = s.startedAt ?? at(1);
  const exit = s.exit === undefined ? 'answered' : s.exit;
  db.prepare(`INSERT INTO turns (agent_id, turn_number, kind, root_kind, root_id, source_message_id,
      started_at, ended_at, exit_reason, answered, effectful_calls)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    WORKER, s.turnNumber, s.kind ?? null, s.rootKind ?? null, s.rootId ?? null, s.sourceMessageId ?? null,
    sqlTime(started), exit === null ? null : sqlTime(started + 60_000), exit, s.answered ?? 1, s.effectful ?? 1,
  );
}

/** A message row with its channel: the reader joins it for the channel word only, never the text. */
function message(id: string, channel: string | null): void {
  db.prepare(`INSERT INTO messages (id, agent_id, lane, role, content, channel, created_at, sent_at)
    VALUES (?, ?, 'owner', 'user', 'a request', ?, ?, ?)`).run(id, WORKER, channel, at(0), at(0));
}

/** An assistant row of a turn, the way the chat's pills read it: content is a JSON array of blocks. */
function assistantRow(agentId: string, turnNumber: number, blocks: unknown[]): void {
  db.prepare(`INSERT INTO messages (id, agent_id, lane, role, content, turn_number, created_at, sent_at)
    VALUES (?, ?, 'owner', 'assistant', ?, ?, ?, ?)`).run(
    `msg-${agentId}-t${turnNumber}`, agentId, JSON.stringify(blocks), turnNumber, at(0), at(0),
  );
}

beforeEach(() => {
  db = new Database(':memory:');
  h.db = db;
  runMigrations();
  db.prepare("INSERT INTO agents (id, name, classification) VALUES (?, 'worker', 'apprentice')").run(WORKER);
});

describe('unattendedWork, the work nobody watched', () => {
  it('leaves out a turn that started at the dashboard', () => {
    message('msg-dash', 'dashboard');
    turn({ turnNumber: 1, rootKind: 'ask', rootId: 'msg-dash', sourceMessageId: 'msg-dash' });
    expect(unattendedWork(at(0))).toEqual([]);
  });

  it('leaves out a turn that started by voice', () => {
    message('msg-voice', 'voice');
    turn({ turnNumber: 1, rootKind: 'ask', rootId: 'msg-voice', sourceMessageId: 'msg-voice' });
    expect(unattendedWork(at(0))).toEqual([]);
  });

  it('lists the newest turn first', () => {
    turn({ turnNumber: 1, startedAt: at(2) });
    turn({ turnNumber: 2, startedAt: at(5) });
    turn({ turnNumber: 3, startedAt: at(3) });
    expect(unattendedWork(at(0)).map((r) => r.turnNumber)).toEqual([2, 3, 1]);
  });

  it('words an agent or engine turn by its root, or by its kind when it has no root', () => {
    turn({ turnNumber: 1, rootKind: 'a2a', rootId: 'r1' });
    turn({ turnNumber: 2, kind: 'a2a' });
    turn({ turnNumber: 3, rootKind: 'engine', rootId: 'r2' });
    turn({ turnNumber: 4, kind: 'engine' });
    const origins = Object.fromEntries(unattendedWork(at(0)).map((r) => [r.turnNumber, r.origin]));
    expect(origins).toEqual({ 1: 'another agent', 2: 'another agent', 3: 'the Dojo itself', 4: 'the Dojo itself' });
  });

  it('names the schedule that fired an occurrence turn', () => {
    db.prepare(`INSERT INTO work (id, kind, agent_id, assignee_agent, requester, root_kind, root_id,
        state, intent, wakes, closes_thread, title, opened_at, updated_at)
      VALUES ('sched-1', 'task', ?, ?, 'owner', 'tracker', 'root-x', 'claimed', 'DO', 1, 0,
              'Morning digest', ?, ?)`).run(WORKER, WORKER, at(0), at(0));
    db.prepare(`INSERT INTO work (id, kind, parent_id, agent_id, assignee_agent, requester, requester_id,
        root_kind, root_id, state, intent, wakes, closes_thread, title, sequence, next_run_at,
        opened_at, updated_at)
      VALUES ('run-1', 'occurrence', 'sched-1', ?, ?, 'schedule', 'sched-1', 'schedule', 'sched-1',
              'open', 'occurrence', 0, 0, 'occurrence #1', 1, ?, ?, ?)`).run(WORKER, WORKER, at(1), at(1), at(1));
    turn({ turnNumber: 1, rootKind: 'occurrence', rootId: 'run-1' });
    expect(unattendedWork(at(0))).toEqual([{
      agentId: WORKER, agentName: 'worker', turnNumber: 1, startedAt: sqlTime(at(1)),
      origin: 'a schedule: "Morning digest"', tools: [], ended: 'finished',
    }]);
  });

  it('words an occurrence turn with no schedule of its own as just a schedule', () => {
    db.prepare(`INSERT INTO work (id, kind, parent_id, agent_id, assignee_agent, requester, root_kind,
        root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
      VALUES ('run-2', 'occurrence', NULL, ?, ?, 'schedule', 'schedule', 'run-2', 'open', 'occurrence',
              0, 0, NULL, ?, ?)`).run(WORKER, WORKER, at(1), at(1));
    turn({ turnNumber: 1, rootKind: 'occurrence', rootId: 'run-2' });
    expect(unattendedWork(at(0))).toEqual([{
      agentId: WORKER, agentName: 'worker', turnNumber: 1, startedAt: sqlTime(at(1)),
      origin: 'a schedule', tools: [], ended: 'finished',
    }]);
  });

  it('names the channel a message turn arrived by', () => {
    message('msg-im', 'imessage');
    turn({ turnNumber: 1, rootKind: 'ask', rootId: 'msg-im', sourceMessageId: 'msg-im' });
    expect(unattendedWork(at(0))).toEqual([{
      agentId: WORKER, agentName: 'worker', turnNumber: 1, startedAt: sqlTime(at(1)),
      origin: 'a message by iMessage', tools: [], ended: 'finished',
    }]);
  });

  it.each([['phone', 'a message by phone'], ['email', 'a message by email']])(
    'words a %s message turn as "%s"', (channel, origin) => {
      message('msg-ch', channel);
      turn({ turnNumber: 1, rootKind: 'ask', rootId: 'msg-ch', sourceMessageId: 'msg-ch' });
      expect(unattendedWork(at(0))[0].origin).toBe(origin);
    });

  it('reads a turn with no root and no kind as unknown', () => {
    turn({ turnNumber: 1, effectful: 0 });
    expect(unattendedWork(at(0))).toEqual([{
      agentId: WORKER, agentName: 'worker', turnNumber: 1, startedAt: sqlTime(at(1)),
      origin: 'unknown', tools: [], ended: 'finished',
    }]);
  });

  it('leaves out a turn that made no effectful call and answered nothing', () => {
    turn({ turnNumber: 1, exit: 'park', answered: 0, effectful: 0 });
    expect(unattendedWork(at(0))).toEqual([]);
  });

  it('leaves out a turn older than the window', () => {
    turn({ turnNumber: 1, startedAt: at(-60) });
    expect(unattendedWork(at(0))).toEqual([]);
  });

  it('words the end by the exit reason', () => {
    turn({ turnNumber: 1, exit: 'answered', effectful: 0 });
    turn({ turnNumber: 2, exit: 'stop', answered: 0, startedAt: at(2) });
    turn({ turnNumber: 3, exit: 'iteration_cap', answered: 0, startedAt: at(3) });
    turn({ turnNumber: 4, exit: null, answered: 0, startedAt: at(4) });
    const endedOf = Object.fromEntries(unattendedWork(at(0)).map((t) => [t.turnNumber, t.ended]));
    expect(endedOf).toEqual({ 1: 'finished', 2: 'stopped', 3: 'cut short', 4: 'still running' });
  });

  it('names the tools a listed turn used and leaves the bookkeeping out', () => {
    turn({ turnNumber: 1 });
    assistantRow(WORKER, 1, [
      { type: 'tool_use', name: 'web_search', input: { q: 'a question' } },
      { type: 'tool_use', name: 'exec', input: { command: 'ls' } },
      { type: 'tool_use', name: 'work_list', input: {} },
      { type: 'text', text: 'a reply' },
    ]);
    const listed = unattendedWork(at(0));
    expect(listed).toHaveLength(1);
    expect(listed[0].tools).toEqual(['web_search', 'exec']);
  });

  it('keeps another agent\'s tools out of a turn with the same number', () => {
    db.prepare("INSERT INTO agents (id, name, classification) VALUES ('agent-other', 'other', 'apprentice')").run();
    turn({ turnNumber: 1 });
    assistantRow(WORKER, 1, [{ type: 'tool_use', name: 'exec', input: {} }]);
    assistantRow('agent-other', 1, [{ type: 'tool_use', name: 'web_search', input: {} }]);
    const listed = unattendedWork(at(0));
    expect(listed).toHaveLength(1);
    expect(listed[0].tools).toEqual(['exec']);
  });

  it('lists no tools for a turn whose assistant rows hold none', () => {
    turn({ turnNumber: 1 });
    assistantRow(WORKER, 1, [{ type: 'text', text: 'a reply' }]);
    const listed = unattendedWork(at(0));
    expect(listed).toHaveLength(1);
    expect(listed[0].tools).toEqual([]);
  });
});
