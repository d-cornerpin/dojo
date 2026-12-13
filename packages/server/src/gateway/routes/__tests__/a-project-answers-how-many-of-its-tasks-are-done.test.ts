// One project, asked for by id, answers with its task counts over all its tasks; an unknown id is not found.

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
import { seedTrackerProject, seedTrackerTask } from '../../../work/__tests__/work-fixture.js';
import { createServer } from '../../server.js';

const app = createServer().app;
const auth = { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}` };

describe('a project answers how many of its tasks are done', () => {
  beforeEach(() => {
    const db = new Database(':memory:');
    mockDb.current = db;
    runMigrations(db);
    seedTrackerProject(db, { id: 'p1', agentId: 'a1' });
    // A done row must name its delivery (the spine's own check), so the finished tasks share one.
    db.prepare("INSERT INTO deliveries (id, agent_id, tool, channel, outcome, created_at) VALUES ('d1', 'a1', 'chat', 'a2a', 'delivered', datetime('now'))").run();
    const seed = (n: number, status: string) => {
      for (let i = 0; i < n; i++) seedTrackerTask(db, { id: `${status}-${i}`, agentId: 'a1', projectId: 'p1', status,
        closed_at: status === 'in_progress' ? null : 1700000000000, result_delivery_id: status === 'complete' ? 'd1' : null });
    };
    seed(60, 'complete'); seed(2, 'in_progress'); seed(1, 'cancelled');
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('counts every task of the project by state', async () => {
    const res = await app.request('/api/tracker/projects/p1', { headers: auth });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.taskCounts).toMatchObject({ complete: 60, inProgress: 2, cancelled: 1 });
  });

  it('says an unknown project is not found', async () => {
    const res = await app.request('/api/tracker/projects/nope', { headers: auth });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'Project not found' });
  });

  it('refuses a request without a token', async () => {
    const res = await app.request('/api/tracker/projects/p1');
    expect(res.status).toBe(401);
  });
});
