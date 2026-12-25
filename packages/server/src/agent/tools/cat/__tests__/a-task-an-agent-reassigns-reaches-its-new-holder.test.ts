// An agent hands its task to another, naming it by title: the new holder is woken for it, and the one who
// moved it is not told what it did itself. The Dreamer's move to the main agent wakes nobody.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: () => undefined }));
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { runMigrations } from '../../../../db/migrations.js';
import { openTrackerTask } from '../../../../work/tracker-store.js';
import { trackerHandlers } from '../tracker.js';

const GIVER = '11111111-1111-1111-1111-111111111111';
const TAKER = '22222222-2222-2222-2222-222222222222';
const heard = (agentId: string): string[] =>
  (mockDb.current!.prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '%Water the plants%'").all(agentId) as Array<{ content: string }>)
    .map((r) => r.content);

describe('a task an agent reassigns reaches its new holder', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    for (const [id, name] of [[GIVER, 'Giver'], [TAKER, 'Taker']]) {
      mockDb.current.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, ?, NULL, 'idle', '{}')").run(id, name);
    }
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('wakes the new holder', async () => {
    openTrackerTask({
      title: 'Water the plants', status: 'in_progress', assignedTo: GIVER, createdBy: GIVER,
      origin: { kind: 'model', sourceMessageId: null, turn: 1, convKey: null },
    });
    const out = await trackerHandlers['work_update:reassign']!({
      agentId: GIVER, args: { task_id: 'Water the plants', assigned_to: TAKER, cause: 'coordination' },
    } as never);
    expect(out.isError).toBe(false);
    await vi.waitFor(() => expect(heard(TAKER)).toEqual([expect.stringContaining('Giver gave you the task')]));
    expect(heard(GIVER)).toEqual([]);
  });

  it('does not tell the new holder to start a step that still waits for an earlier one', async () => {
    const origin = { kind: 'model' as const, sourceMessageId: null, turn: 1, convKey: null };
    const first = openTrackerTask({ title: 'Buy the watering can', status: 'in_progress', assignedTo: GIVER, createdBy: GIVER, origin });
    openTrackerTask({ title: 'Water the plants', status: 'on_deck', assignedTo: GIVER, createdBy: GIVER, dependsOn: [first], origin });
    const out = await trackerHandlers['work_update:reassign']!({
      agentId: GIVER, args: { task_id: 'Water the plants', assigned_to: TAKER, cause: 'coordination' },
    } as never);
    expect(out.isError).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(heard(TAKER)).toEqual([]);
  });

  it('tells the new holder once of a step already under way, though an earlier one is unfinished', async () => {
    const origin = { kind: 'model' as const, sourceMessageId: null, turn: 1, convKey: null };
    const first = openTrackerTask({ title: 'Buy the watering can', status: 'in_progress', assignedTo: GIVER, createdBy: GIVER, origin });
    openTrackerTask({ title: 'Water the plants', status: 'in_progress', assignedTo: GIVER, createdBy: GIVER, dependsOn: [first], origin });
    const out = await trackerHandlers['work_update:reassign']!({
      agentId: GIVER, args: { task_id: 'Water the plants', assigned_to: TAKER, cause: 'coordination' },
    } as never);
    expect(out.isError).toBe(false);
    await vi.waitFor(() => expect(heard(TAKER)).toEqual([expect.stringContaining('Giver gave you the task')]));
  });

  it('moves a task from the Dreamer to the main agent without waking it', async () => {
    for (const id of ['dreamer', 'primary']) {
      mockDb.current!.prepare("INSERT OR IGNORE INTO agents (id, name, model_id, status, config) VALUES (?, ?, NULL, 'idle', '{}')").run(id, id);
    }
    openTrackerTask({
      title: 'Water the plants', status: 'in_progress', assignedTo: 'dreamer', createdBy: 'primary',
      origin: { kind: 'model', sourceMessageId: null, turn: 1, convKey: null },
    });
    const out = await trackerHandlers['work_update:reassign']!({
      agentId: 'dreamer', args: { task_id: 'Water the plants', assigned_to: 'primary', cause: 'coordination' },
    } as never);
    expect(out.isError).toBe(false);
    expect(mockDb.current!.prepare("SELECT agent_id FROM work WHERE title = 'Water the plants'").get()).toEqual({ agent_id: 'primary' });
    expect(heard('primary')).toEqual([]);
  });
});
