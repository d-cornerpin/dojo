// A note the database does not take is an error, so the form keeps it; a project delete that fails part way
// removes nothing, its run history included.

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
import { seedTrackerTask, seedTrackerProject } from '../../../work/__tests__/work-fixture.js';
import { claimOccurrence } from '../../../work/occurrences.js';
import { createServer } from '../../server.js';

const app = createServer().app;
const auth = { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}` };
const count = (sql: string): number => (mockDb.current!.prepare(sql).get() as { n: number }).n;

describe('a failed write on the task board', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    mockDb.current.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('a1', 'Worker', NULL, 'idle', '{}')").run();
    seedTrackerProject(mockDb.current, { id: 'p1', title: 'Garden' });
    seedTrackerTask(mockDb.current, { id: 'task-water-1', title: 'Water', agentId: 'a1', status: 'on_deck', projectId: 'p1' });
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('a typed note that is not saved answers with an error', async () => {
    mockDb.current!.exec("CREATE TRIGGER no_notes BEFORE INSERT ON work_events WHEN NEW.kind = 'audit' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const res = await app.request('/api/tracker/tasks/task-water-1/observation', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ note: 'the hose leaks' }),
    });
    expect(res.status).toBe(500);
    expect((await res.json()).ok).toBe(false);
  });

  it('a project delete that fails keeps the runs', async () => {
    mockDb.current!.prepare("UPDATE work SET next_run_at = 1000, schedule_status = 'waiting' WHERE id = 'task-water-1'").run();
    expect(claimOccurrence({ workId: 'task-water-1', sequence: 1, occurrenceMs: 1000, nowMs: Date.now(), nextRunMs: null, agentId: 'a1' })).toBeTruthy();
    mockDb.current!.exec("CREATE TRIGGER no_delete BEFORE DELETE ON work WHEN OLD.id = 'p1' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const res = await app.request('/api/tracker/projects/p1?anyway=1', { method: 'DELETE', headers: auth });
    expect(res.status).toBe(500);
    expect(count("SELECT COUNT(*) AS n FROM work WHERE kind = 'occurrence' AND parent_id = 'task-water-1'")).toBe(1);
  });
});
