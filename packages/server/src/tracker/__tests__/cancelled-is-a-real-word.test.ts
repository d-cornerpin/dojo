// Proves `cancelled` is terminal in its own right: `isTerminalTaskStatus` accepts it and the
// tracker view round-trips it to `abandoned` and back; other synonyms keep their mapping.

import { holdOf } from '../../work/done/hold.js';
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
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: async () => { /* no-op */ } }),
}));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: () => { /* no-op */ } }));
vi.mock('../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../memory/message-store.js')>()),
  insertEngineEventIfAbsent: () => null,
}));
vi.mock('../pm-agent.js', () => ({
  ensurePMAgentRunning: () => { /* no-op */ },
}));
vi.mock('../notify.js', () => ({
  injectTaskAssignmentNotification: () => { /* no-op */ },
}));
vi.mock('../../config/platform.js', () => ({
  getPrimaryAgentId: () => 'primary',
  isPrimaryAgent: (id: string) => id === 'primary',
  getPMAgentId: () => 'pm',
  getOwnerName: () => 'the owner',
  isPMAgent: (id: string) => id === 'pm',
}));

import { trackerUpdateStatus, trackerListActive } from '../tools.js';
import { createWorkTable, seedTrackerTask } from '../../work/__tests__/work-fixture.js';
import { statusToState, stateToStatus } from '../../work/tracker-view.js';
import { isTerminalTaskStatus } from '../../agent/tool-helpers.js';
import { FX } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

const AGENT = 'a1';
const TASK = 'task-cancel-0001';

function applySchema(db: Database.Database): void {
  createWorkTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY, name TEXT, status TEXT, agent_type TEXT, model_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO agents (id, name, status) VALUES ('a1', 'Agent One', 'idle');
    CREATE TABLE IF NOT EXISTS task_log (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, from_entity TEXT NOT NULL,
      entry_kind TEXT NOT NULL, from_status TEXT, to_status TEXT, reason TEXT,
      action_taken TEXT, note TEXT, evidence_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      id TEXT PRIMARY KEY, agent_id TEXT, outcome TEXT, tool TEXT, created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, agent_id TEXT NOT NULL,
      conversation_id TEXT,
      lane TEXT NOT NULL DEFAULT 'owner' CHECK (lane IN ('owner','a2a','events')),
      origin_intent TEXT, role TEXT NOT NULL, content TEXT NOT NULL,
      display_kind TEXT NOT NULL DEFAULT 'unclassified',
      display_tier TEXT NOT NULL DEFAULT 'agent-only',
      turn_number INTEGER, task_id TEXT, run_id TEXT, conv_key TEXT DEFAULT NULL,
      provenance TEXT NOT NULL DEFAULT 'live',
      swept_at TEXT, served_by_turn INTEGER, answer_message_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

const rowOf = (id = TASK) =>
  mockDb.current!.prepare('SELECT state, closed_at, schedule_status, is_paused, next_run_at FROM work WHERE id = ?')
    .get(id) as { state: string; closed_at: number | null; schedule_status: string; is_paused: number; next_run_at: number | null };

// Reads raw `work_events` payloads, so assertions see the stored text, not a projection.
const logOf = (id = TASK): string =>
  (mockDb.current!.prepare('SELECT kind, payload FROM work_events WHERE work_id = ? ORDER BY id').all(id) as
    Array<{ kind: string; payload: string | null }>)
    .map((r) => `${r.kind} :: ${r.payload ?? ''}`).join('\n');

beforeEach(() => {
  const db = new Database(':memory:');
  applySchema(db);
  mockDb.current = db;
});

// Control: each ordinary status word lands in its mapped state and sets its mapped hold.

describe('§1 status:"cancelled" lands on the spine as `abandoned`', () => {



  it('CONTROL — every other synonym class is untouched', () => {
    // `complete` and `on_deck` stay out: their own rules gate those words, not the table.
    const cases: Array<[string, string, string | null, string, string]> = [
      ['in progress', 'claimed', null, 'wordinprog-01', 'on_deck'],
      ['on hold', 'claimed', 'paused', 'wordonhold-01', 'in_progress'],
      ['stuck', 'claimed', 'blocked', 'wordstuck-01', 'in_progress'],
      ['stalled', 'claimed', 'blocked', 'wordstalled-01', 'in_progress'],
      ['parked', 'claimed', 'paused', 'wordparked-01', 'in_progress'],
    ];
    for (const [word, state, hold, id, from] of cases) {
      seedTrackerTask(mockDb.current!, { id, title: word, status: from });
      const out = trackerUpdateStatus(AGENT, {
        taskId: id, status: word,
        notes: 'waiting for the vendor to send the tracking number',
      });
      expect(out, `${word}: ${out}`).toContain('[OK]');
      expect(rowOf(id).state, word).toBe(state);
      expect(holdOf(id)?.kind ?? null, word).toBe(hold);
    }
  });


});



// `cancelled` counts as terminal and maps to `abandoned` and back through the tracker view.

describe('§3 terminality is not a list of two words any more', () => {
  it('isTerminalTaskStatus accepts cancelled', () => {
    expect(isTerminalTaskStatus('cancelled')).toBe(true);
    expect(isTerminalTaskStatus('complete')).toBe(true);
    expect(isTerminalTaskStatus('fallen')).toBe(true);
    expect(isTerminalTaskStatus('in_progress')).toBe(false);
    expect(isTerminalTaskStatus('paused')).toBe(false);
  });

  it('the tracker view round-trips cancelled in both directions, totally', () => {
    expect(statusToState('cancelled')).toBe('abandoned');
    expect(stateToStatus('abandoned')).toBe('cancelled');
    expect(stateToStatus(statusToState('cancelled'))).toBe('cancelled');
  });

});

