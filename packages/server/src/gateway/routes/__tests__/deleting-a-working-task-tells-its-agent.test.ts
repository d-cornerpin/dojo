// Deleting one board task that an agent is working tells that agent to stop; deleting a task nobody works tells nobody.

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
const auth = { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}` };
const del = (id: string) => app.request(`/api/tracker/tasks/${id}`, { method: 'DELETE', headers: auth });
const count = (sql: string): number => (mockDb.current!.prepare(sql).get() as { n: number }).n;

describe('deleting a working task tells its agent', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    mockDb.current.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('a1', 'Worker', NULL, 'idle', '{}')").run();
    seedTrackerTask(mockDb.current, { id: 't1', title: 'Dig the beds', agentId: 'a1', status: 'in_progress' });
    seedTrackerTask(mockDb.current, { id: 't2', title: 'Buy seeds', agentId: 'a1', status: 'on_deck' });
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('a working task is deleted and its agent is told', async () => {
    const res = await del('t1');
    expect(res.status).toBe(200);
    expect(count("SELECT COUNT(*) AS n FROM work WHERE id = 't1'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM messages WHERE agent_id = 'a1' AND content LIKE '%Dig the beds%'")).toBe(1);
  });

  it('a task nobody works is deleted and nobody is told', async () => {
    const res = await del('t2');
    expect(res.status).toBe(200);
    expect(count("SELECT COUNT(*) AS n FROM work WHERE id = 't2'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM messages WHERE agent_id = 'a1' AND content LIKE '%Buy seeds%'")).toBe(0);
  });

  it('an unknown task is not found', async () => {
    expect((await del('nope')).status).toBe(404);
  });
});
