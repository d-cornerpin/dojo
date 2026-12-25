// A Save that would leave a routine with nothing left to run is refused whole: it stays finished. The start
// is judged on the routine's own clock.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: () => undefined }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));

import { runMigrations } from '../../../db/migrations.js';
import { seedTrackerTask } from '../../../work/__tests__/work-fixture.js';
import { createServer } from '../../server.js';

const app = createServer().app;
const auth = { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}`, 'content-type': 'application/json' };
const save = (body: object) => app.request('/api/tracker/tasks/task-water-1', { method: 'PUT', headers: auth, body: JSON.stringify(body) });
const row = () => mockDb.current!.prepare("SELECT state, priority, next_run_at FROM work WHERE id = 'task-water-1'").get();

describe('a schedule saved on the task board', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    mockDb.current.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('a1', 'Worker', NULL, 'idle', '{}')").run();
    seedTrackerTask(mockDb.current, { id: 'task-water-1', title: 'Water', agentId: 'a1', status: 'on_deck' });
    mockDb.current.exec("UPDATE work SET state = 'abandoned', closed_at = 1700000000000 WHERE id = 'task-water-1'");
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('is refused when the routine has used up its runs', async () => {
    mockDb.current!.exec("UPDATE work SET attempts = 1, schedule_status = 'completed' WHERE id = 'task-water-1'");
    const before = row();
    const res = await save({
      priority: 'high', scheduled_start: '2030-03-01T09:00:00Z', repeat_interval: 1, repeat_unit: 'days',
      repeat_end_type: 'after_count', repeat_end_value: '1',
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('would never run');
    expect(row()).toEqual(before);
  });

  it('is refused when its own zone leaves no day before the end', async () => {
    mockDb.current!.exec("UPDATE work SET tz = 'Pacific/Auckland' WHERE id = 'task-water-1'");
    // Friday evening in UTC, Saturday morning in Auckland.
    const res = await save({
      scheduled_start: '2030-01-04T20:00:00Z', repeat_interval: 1, repeat_unit: 'weekdays',
      repeat_end_type: 'on_date', repeat_end_value: '2030-01-05',
    });
    expect(res.status).toBe(400);
  });
});
