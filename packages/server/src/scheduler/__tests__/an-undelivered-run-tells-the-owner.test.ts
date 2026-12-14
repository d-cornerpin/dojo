// A scheduled run closed without delivering what it owes is told to the owner on the routine's one card
// (`routine:<taskId>`), never as a chat note per run, and never when the task owes nobody a message.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));
const frames: Array<Record<string, unknown>> = [];
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: Record<string, unknown>) => { frames.push(e); },
}));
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
}));

import { onTaskRunComplete } from '../runner.js';
import { runMigrations } from '../../db/migrations.js';
import { seedTrackerTask } from '../../work/__tests__/work-fixture.js';
import { declareDeliverableOnSchedule } from '../../work/deliverable-declaration.js';
import { RUN_STATUS_UNDELIVERED } from '../../work/occurrences.js';
import { OCCURRENCE_EVENT } from '../../work/event-kinds.js';
import { turnRow } from '../../agent/v2/__tests__/helpers/live-turn.js';

const AGENT = 'primary';

/** A one-shot reminder schedule, mid-run: `schedule_status='running'`, no further occurrence. */
function seedReminder(taskKind: string | null): string {
  const id = 'task-reminder';
  seedTrackerTask(mockDb.current!, {
    id, title: 'Reminder: routine', description: 'routine', status: 'in_progress',
    agentId: AGENT, createdBy: AGENT, schedule_status: 'running',
    next_run_at: null, is_paused: 0, task_kind: taskKind,
  });
  if (taskKind) declareDeliverableOnSchedule(id);
  return id;
}

function seedRun(taskId: string): string {
  const id = 'run-1';
  mockDb.current!.prepare(`
    INSERT INTO work (id, kind, parent_id, agent_id, assignee_agent, requester, requester_id,
                      root_kind, root_id, state, intent, wakes, closes_thread, title, sequence,
                      opened_at, updated_at)
    VALUES (?, 'occurrence', ?, ?, ?, 'schedule', ?, 'schedule', ?, 'open',
            'occurrence', 0, 0, 'occurrence #1', 1, ?, ?)
  `).run(id, taskId, AGENT, AGENT, taskId, taskId, Date.now() - 60_000, Date.now() - 60_000);
  return id;
}

const settledRunStatus = (id: string): string | null => {
  const r = mockDb.current!.prepare(
    `SELECT json_extract(payload, '$.run_status') AS s FROM work_events
      WHERE work_id = ? AND kind = ? ORDER BY id DESC LIMIT 1`,
  ).get(id, OCCURRENCE_EVENT.settled) as { s: string | null } | undefined;
  return r?.s ?? null;
};

const routineCards = (): string[] => (mockDb.current!.prepare(
  "SELECT value FROM healer_state WHERE scope = 'owner_told' AND key LIKE 'routine:%'",
).all() as Array<{ value: string }>).map((r) => r.value);

beforeEach(() => {
  frames.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Agent', 'idle')").run(AGENT);
});

describe('an undelivered reminder closed without delivering is never closed in silence', () => {
  it('the owner is told on the routine\'s one card that nothing was delivered', async () => {
    const taskId = seedReminder('reminder');
    const runId = seedRun(taskId);

    await onTaskRunComplete(taskId, 'failed', 'Auto-failed: assigned agent idle for 30+ minutes');

    expect(settledRunStatus(runId)).toBe(RUN_STATUS_UNDELIVERED);
    const cards = routineCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toContain('ended without the message it owes');
    expect(frames.some((f) => f.type === 'chat:error' && f.code === 'FLOOR_GHOSTED')).toBe(false);
  });

  it('CONTROL: a task that owes NOBODY a message closes failed with no routine card', async () => {
    const taskId = seedReminder(null);
    const runId = seedRun(taskId);

    await onTaskRunComplete(taskId, 'failed', 'Auto-failed: assigned agent idle for 30+ minutes');

    expect(settledRunStatus(runId)).toBe('failed');
    expect(routineCards()).toEqual([]);
  });

  it('CONTROL: a reminder run that DID deliver is closed complete with no routine card', async () => {
    const taskId = seedReminder('reminder');
    const runId = seedRun(taskId);
    mockDb.current!.prepare(
      `INSERT INTO messages (id, agent_id, role, content, display_kind, display_tier)
       VALUES ('m-1', ?, 'assistant', 'Time to stretch.', 'agent-text', 'user-visible')`,
    ).run(AGENT);
    mockDb.current!.prepare(
      `INSERT INTO deliveries (id, agent_id, outcome, tool, channel, created_at, turn_number, message_id, root_kind, root_id)
       VALUES ('d-1', ?, 'delivered', 'dashboard', 'dashboard', ?, ?, 'm-1', 'occurrence', ?)`,
    ).run(AGENT, new Date().toISOString().slice(0, 19).replace('T', ' '), turnRow(AGENT, 4621, { kind: 'occurrence', id: runId }), runId);

    await onTaskRunComplete(taskId, 'complete', 'delivered');

    expect(settledRunStatus(runId)).toBe('complete');
    expect(routineCards()).toEqual([]);
  });

  it('one card per routine: two undelivered runs of the same task leave one card counting 2', async () => {
    const taskId = seedReminder('reminder');
    seedRun(taskId);
    await onTaskRunComplete(taskId, 'failed', 'Auto-failed: assigned agent idle for 30+ minutes');
    mockDb.current!.prepare(
      `INSERT INTO work (id, kind, parent_id, agent_id, assignee_agent, requester, requester_id, root_kind, root_id, state, intent, wakes, closes_thread, title, sequence, opened_at, updated_at)
       VALUES ('run-2', 'occurrence', ?, ?, ?, 'schedule', ?, 'schedule', ?, 'open', 'occurrence', 0, 0, 'occurrence #2', 2, ?, ?)`,
    ).run(taskId, AGENT, AGENT, taskId, taskId, Date.now(), Date.now());
    await onTaskRunComplete(taskId, 'failed', 'Auto-failed: assigned agent idle for 30+ minutes');

    const cards = routineCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toContain('last 2 scheduled runs');
  });
});
