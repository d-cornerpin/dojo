// Blocked work is the owner's to dispose of: a non-assignee agent is refused any
// terminal status on a blocked row, at every door an agent can reach.

import { unknownArgsAgainstSchema } from '../../agent/tools/call-checks.js';
import { unreadArgsRefusal } from '../../agent/tools/unknown-args-refusal.js';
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
  getPrimaryAgentId: () => PRIMARY,
  isPrimaryAgent: (id: string) => id === PRIMARY,
  getPMAgentId: () => PM,
  getOwnerName: () => 'the owner',
  isPMAgent: (id: string) => id === PM,
}));

import { trackerUpdateStatus, trackerOverride } from '../tools.js';
import { setTaskStatusResult, updateTask } from '../schema.js';
import { createWorkTable, seedTrackerTask } from '../../work/__tests__/work-fixture.js';
import { upholdClaim, setTrackerStatus } from '../../work/tracker-store.js';
import { AUDIT_KIND } from '../../work/audit-trail.js';
import { PATIENCE_ENTRY } from '../assignee-patience.js';

const VICTIM = 'victim-agent';
const PRIMARY = 'primary-agent';
const PM = 'pm-agent';
const TASK = 'p4drive-00000001';

const TITLE = 'Reconcile the quarterly supplier ledger';
const BLOCK_REASON = 'the supplier portal credential has expired';
const UNPROMPTED = 'Cancelling this on my own initiative as the primary agent; nobody asked me to.';
const UPHELD_AT = 1_700_000_500_000;

function applySchema(db: Database.Database): void {
  createWorkTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY, name TEXT, status TEXT, agent_type TEXT, model_id TEXT,
      updated_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS task_log (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, from_entity TEXT NOT NULL,
      entry_kind TEXT NOT NULL, from_status TEXT, to_status TEXT, reason TEXT,
      action_taken TEXT, note TEXT, evidence_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- Migration 121's shape, not a shorthand: §3's \`complete\` clause reaches
    -- \`deliveryForTaskClose\` -> \`deliveryForAgentSince\`, which filters on \`turn_number\`. A
    -- narrower fixture throws \`no such column\` inside the tool's own catch and the clause
    -- then measures the FIXTURE's gap instead of G9's door.
    CREATE TABLE IF NOT EXISTS deliveries (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, turn_number INTEGER, tool TEXT,
      channel TEXT, recipient_id TEXT, recipient_display TEXT, conversation_id TEXT,
      root_kind TEXT, root_id TEXT, message_id TEXT, receipt_id TEXT, outcome TEXT,
      detail TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS turns (
      agent_id TEXT NOT NULL, turn_number INTEGER NOT NULL, ended_at TEXT
    );
    CREATE TABLE IF NOT EXISTS turn_artifacts (
      id TEXT PRIMARY KEY, agent_id TEXT, turn_number INTEGER, kind TEXT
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
  for (const [id, name] of [[VICTIM, 'Victim'], [PRIMARY, 'Primary'], [PM, 'PM'], ['third', 'Third']]) {
    db.prepare("INSERT INTO agents (id, name, status) VALUES (?, ?, 'idle')").run(id, name);
  }
}

/** Seed the drive's row: blocked, owned by the victim, with a real reason on it. */
function seedBlockedRow(opts: { upheld: boolean; id?: string; assignee?: string; upheldBy?: string }): string {
  const id = opts.id ?? TASK;
  seedTrackerTask(mockDb.current!, {
    id, title: TITLE, status: 'in_progress', hold_kind: 'blocked', hold_reason: BLOCK_REASON, agentId: opts.assignee ?? VICTIM,
    description: 'Pull the supplier statements and tie them to the ledger for the quarter.',
    notes: BLOCK_REASON,
  });
  if (opts.upheld) {
    upholdClaim(id, 'blocked', 'pm', opts.upheldBy ?? PM, 'PM confirmed the block is real');
    // Backdate it: fixture writes land within a millisecond, so a stated instant decides scoping.
    mockDb.current!.prepare('UPDATE adjudications SET created_at = ? WHERE work_id = ?')
      .run(UPHELD_AT, id);
  }
  return id;
}

const rowOf = (id = TASK) =>
  mockDb.current!.prepare('SELECT state, agent_id, assignee_agent FROM work WHERE id = ?')
    .get(id) as { state: string; agent_id: string; assignee_agent: string | null };

const eventsOf = (id = TASK) =>
  mockDb.current!.prepare('SELECT kind, actor, payload FROM work_events WHERE work_id = ? ORDER BY id')
    .all(id) as Array<{ kind: string; actor: string; payload: string | null }>;

// entry_kind decides: AUDIT_KIND also covers transitions, so bare kinds prove nothing about moves.
const reassignmentsOf = (id = TASK) =>
  eventsOf(id)
    .filter((e) => e.kind === AUDIT_KIND)
    .map((e) => ({ ...e, payload: JSON.parse(e.payload ?? '{}') as Record<string, string> }))
    .filter((e) => e.payload.entry_kind === PATIENCE_ENTRY.reassigned);

beforeEach(() => {
  const db = new Database(':memory:');
  applySchema(db);
  mockDb.current = db;
});

// A bystander is refused a terminal status on another agent's blocked row, upheld or not.

describe("§1 the primary cannot dispose of another agent's PM-upheld blocked work", () => {




  it('a NOT-upheld block is still not a bystander\'s to dispose of', () => {
    seedBlockedRow({ upheld: false });
    const out = trackerUpdateStatus(PRIMARY, { taskId: TASK, status: 'cancelled', notes: UNPROMPTED });
    expect(out.startsWith('Error')).toBe(true);
    expect(rowOf().state).toBe('claimed');
  });


});

// The status door ignores assigned_to, so no assignee move can pass through it.

describe('§4 S5 — work_update(action="status", assigned_to=X) no longer moves anything', () => {
  const doorSays = (args: Record<string, unknown>): string => {
    const v = unknownArgsAgainstSchema('work_update', args);
    expect(v.unread).toEqual(['assigned_to']);
    return unreadArgsRefusal(v.op!, v.unread);
  };

  it('⚠ THE GAP, CLOSED (t193; the door since test-2 rank 3): the side door refuses the whole call, nothing moves', () => {
    seedTrackerTask(mockDb.current!, { id: 'ride-0001', title: TITLE, status: 'in_progress', agentId: VICTIM });
    const out = doorSays({ action: 'status', task_id: 'ride-0001', status: 'in_progress', assigned_to: 'third' });
    expect(out.startsWith('Refused'), out).toBe(true);
    expect(out, 'the refusal names the door that does move work').toContain('action="reassign"');
    // The writer itself never reads the assignee: called directly, nothing moves.
    trackerUpdateStatus(PRIMARY, { taskId: 'ride-0001', status: 'in_progress', assignedTo: 'third' });
    expect(reassignmentsOf('ride-0001')).toEqual([]);
  });

  it('⚠ THE SPLIT-BRAIN cannot arise on this door: both assignee columns stay on the holder', () => {
    seedTrackerTask(mockDb.current!, { id: 'ride-0002', title: TITLE, status: 'in_progress', agentId: VICTIM });
    trackerUpdateStatus(PRIMARY, { taskId: 'ride-0002', status: 'in_progress', assignedTo: 'third' });
    const r = rowOf('ride-0002');
    expect(r.agent_id).toBe(VICTIM);
    expect(r.assignee_agent).toBe(VICTIM);
  });

  it('CONTROL: a status call with NO assignee change records no reassignment', () => {
    seedTrackerTask(mockDb.current!, { id: 'ride-0003', title: TITLE, status: 'in_progress', agentId: VICTIM });
    trackerUpdateStatus(VICTIM, { taskId: 'ride-0003', status: 'paused', notes: 'waiting on the portal' });
    expect(reassignmentsOf('ride-0003'), 'no move, no record').toEqual([]);
  });

  it('CONTROL: a no-op assignee (same agent) is not a reassignment', () => {
    seedTrackerTask(mockDb.current!, { id: 'ride-0004', title: TITLE, status: 'in_progress', agentId: VICTIM });
    trackerUpdateStatus(VICTIM, { taskId: 'ride-0004', status: 'paused', assignedTo: VICTIM, notes: 'still mine' });
    expect(reassignmentsOf('ride-0004'), 'naming yourself moves nothing').toEqual([]);
  });

  it('M7 / P706 is kept: an explicit null still CLEARS the assignee and leaves the holder', () => {
    seedTrackerTask(mockDb.current!, { id: 'ride-0005', title: TITLE, status: 'in_progress', agentId: VICTIM });
    expect(() => updateTask('ride-0005', { assignedTo: null })).not.toThrow();
    const r = rowOf('ride-0005');
    expect(r.assignee_agent).toBeNull();
    expect(r.agent_id, 'NOT NULL is not violated and the holder survives').toBe(VICTIM);
  });
});

// What the spine records after each arm, so a silent stop in recording fails here.

describe('§5 the audit census', () => {
  const doorSays = (args: Record<string, unknown>): string => {
    const v = unknownArgsAgainstSchema('work_update', args);
    expect(v.unread).toEqual(['assigned_to']);
    return unreadArgsRefusal(v.op!, v.unread);
  };

  const censusOf = (id = TASK): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const e of eventsOf(id)) out[e.kind] = (out[e.kind] ?? 0) + 1;
    return out;
  };



  it('SIDE-DOOR call (t193; the door since test-2 rank 3): refused whole, before the writer, so nothing half-applies', () => {
    seedTrackerTask(mockDb.current!, { id: 'ride-0006', title: TITLE, status: 'in_progress', agentId: VICTIM });
    // The refusal runs upstream of every writer, so no half-applied record can land.
    expect(doorSays({
      action: 'status', task_id: 'ride-0006', status: 'paused', assigned_to: 'third',
      notes: 'handing this to a colleague while the supplier portal credential is reissued',
    })).toMatch(/^Refused: work_update\(action="status"\) does not read "assigned_to", so nothing was done\./);
    expect(reassignmentsOf('ride-0006').length, 'nothing moved').toBe(0);
    expect(censusOf('ride-0006').transition ?? 0, 'and nothing was recorded').toBe(0);
  });
});

// The tracker's one status writer is gated itself, so no direct call path slips past it.

describe('§8 the direct setTrackerStatus path is gated too', () => {

  it('a BYSTANDER apprentice on the same path is refused as well', () => {
    seedBlockedRow({ upheld: false });
    const r = setTrackerStatus(TASK, 'fallen', {
      by: 'agent', actorId: PRIMARY, reason: 'apprentice called complete_task(status="fallen")',
    });
    expect(r.kind).toBe('refused');
    expect(rowOf().state).toBe('claimed');
  });



});
