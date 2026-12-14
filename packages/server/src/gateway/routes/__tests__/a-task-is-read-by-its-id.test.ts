// One task is read by its id, so the dashboard can load the task an address names.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: () => undefined }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { seedTrackerTask } from '../../../work/__tests__/work-fixture.js';
import { trackerRouter } from '../tracker.js';

describe('a task is read by its id', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    mockDb.current.prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_display, root_kind, root_id, outcome)
      VALUES ('d1', 'a1', 1, 'send_message', 'dashboard', 'the owner', 'task', 't1', 'delivered')`).run();
    seedTrackerTask(mockDb.current, { id: 't1', title: 'Book the venue', status: 'complete', goal: 'A room for 40', result: 'Booked for 40', closed_at: 1700000000000, result_delivery_id: 'd1' });
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('a finished task comes back with its title, goal and result', async () => {
    const res = await trackerRouter.request('/tasks/t1');
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data: { id: string; title: string; goal: string; result: string; status: string } };
    expect(body.ok).toBe(true);
    expect(body.data).toMatchObject({ id: 't1', title: 'Book the venue', goal: 'A room for 40', result: 'Booked for 40', status: 'complete' });
  });

  it('an unknown id gives 404', async () => {
    const res = await trackerRouter.request('/tasks/no-such-task');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'Task not found' });
  });
});
