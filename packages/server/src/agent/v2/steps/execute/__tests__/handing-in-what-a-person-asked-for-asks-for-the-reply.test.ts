// On a turn the engine started, handing in a task a person asked for tells the agent to reply with the outcome,
// until that person has been answered. A status change ends nothing and carries no note.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import type { ToolCall } from '@dojo/shared';

const mockDb = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../tools/index.js', async () => {
  const { toolsMock, executeToolSpy } = await import('./helpers/stop-scenario.js');
  executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => ({ toolCallId: tc.id, name: tc.name, content: 'ok', isError: false }));
  return toolsMock(await vi.importActual('../../../../tools/index.js'));
});

import { runMigrations } from '../../../../../db/migrations.js';
import { runExecute } from '../index.js';
import { call, ctxFor, freshState } from './helpers/stop-scenario.js';

const AGENT = 'courier';
const db = (): Database.Database => mockDb.current as Database.Database;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name) VALUES (?, 'Courier')").run(AGENT);
  const opened = Date.now() - 60_000;
  db().prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
     VALUES ('task-1', 'task', ?, 'agent', 'engine_scaffold', 'task-1', 'open', 'tracker', 0, 0, 'the work', ?, ?)`,
  ).run(AGENT, opened, opened);
});

/** The result of one work_update call on the task, on a turn no waiting person started. */
async function resultOf(args: Record<string, unknown>): Promise<string> {
  const ctx = { ...ctxFor(AGENT, [call('work_update', { task_id: 'task-1', ...args })]), db: db(), hasUnansweredUser: false };
  return (await runExecute(freshState(AGENT), ctx)).state.toolResults[0]!.content;
}

describe('handing in what a person asked for asks for the reply', () => {
  it('nobody was answered yet: the agent is told to reply with the outcome', async () => {
    const content = await resultOf({ action: 'hand_in', outcome: 'finished' });
    expect(content).toContain('Reply to them now with the outcome');
    expect(content).not.toContain('this was internal bookkeeping');
  });

  it('they were answered already: no note', async () => {
    db().prepare(
      `INSERT INTO messages (id, agent_id, role, content, lane, display_kind, display_tier, created_at)
       VALUES ('answer', ?, 'assistant', 'The cheaper of the two is the better fit for three people.', 'owner', 'agent-text', 'user-visible', ?)`,
    ).run(AGENT, Date.now());
    expect(await resultOf({ action: 'hand_in', outcome: 'finished' })).toBe('ok');
  });

  it('a status change: no note', async () => {
    expect(await resultOf({ action: 'status', status: 'paused' })).toBe('ok');
  });
});
