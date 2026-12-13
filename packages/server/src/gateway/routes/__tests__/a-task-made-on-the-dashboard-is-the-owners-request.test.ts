// A task or project the owner makes on the Tracker page is recorded as his request: a helper finishing it
// owes the result to him, not to the main agent.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: () => undefined }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));
vi.mock('../../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));

import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { askerOf } from '../../../work/done/asker.js';
import { resolveProjectId } from '../../../tracker/schema.js';
import { createServer } from '../../server.js';

const app = createServer().app;
const auth = { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}`, 'content-type': 'application/json' };
const post = (path: string, body: object) =>
  app.request(`/api/tracker${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
const json = async (res: Awaited<ReturnType<typeof post>>) => await res.json() as { data: never };
const row = (id: string) => mockDb.current!.prepare(
  'SELECT requester, requester_id, agent_id FROM work WHERE id = ?',
).get(id) as { requester: string; requester_id: string; agent_id: string };

describe('a task made on the dashboard is the owner\'s request', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    const add = mockDb.current.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, ?, NULL, 'idle', '{}')");
    add.run('a1', 'Main');
    add.run('a2', 'Helper');
    mockDb.current.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'a1')").run();
    clearPlatformConfigCache();
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('holds an unassigned task for the main agent as the owner\'s request', async () => {
    const res = await post('/tasks', { title: 'Water the plants' });
    expect(res.status).toBe(201);
    const { id } = (await json(res)).data as { id: string };
    expect(row(id)).toEqual({ requester: 'owner', requester_id: 'user', agent_id: 'a1' });
  });

  it('leaves an unassigned task owed to the owner when its holder is asked', async () => {
    const { id } = (await json(await post('/tasks', { title: 'Water the plants' }))).data as { id: string };
    expect(askerOf(id)).toMatchObject({ kind: 'person', owner: true });
  });

  it('hands a task given to a helper to that helper as the owner\'s request', async () => {
    const { id } = (await json(await post('/tasks', { title: 'Rake the leaves', assignedTo: 'a2' }))).data as { id: string };
    expect(row(id)).toEqual(expect.objectContaining({ requester_id: 'user', agent_id: 'a2' }));
    expect(askerOf(id)).toMatchObject({ kind: 'person', owner: true });
  });

  it('opens a project and its inline tasks as the owner\'s request', async () => {
    const res = await post('/projects', {
      title: 'Repaint the garage', level: 2,
      tasks: [{ title: 'Scrape the old paint', assignedTo: 'a2' }, { title: 'Buy the paint' }],
    });
    expect(res.status).toBe(201);
    const { projectId, taskIds } = (await json(res)).data as { projectId: string; taskIds: string[] };
    expect(row(projectId)).toEqual({ requester: 'owner', requester_id: 'user', agent_id: 'a1' });
    expect(row(taskIds[1]!).agent_id).toBe('a1');
  });

  it('creates a project whose inline task the owner left unassigned even when the main agent has ended', async () => {
    mockDb.current!.prepare("UPDATE agents SET status = 'terminated' WHERE id = 'a1'").run();
    const res = await post('/projects', {
      title: 'Repaint the garage', level: 2,
      tasks: [{ title: 'Buy the paint' }],
    });
    expect(res.status).toBe(201);
  });

  it('lists the owner\'s project on the board', async () => {
    const { projectId } = (await json(await post('/projects', { title: 'Repaint the garage', level: 2 }))).data as { projectId: string };
    const listed = (await json(await app.request('/api/tracker/projects', { headers: auth }))).data as Array<{ id: string }>;
    expect(listed.map((p) => p.id)).toContain(projectId);
  });

  it('finds the project by its title through the main agent that holds it', async () => {
    const { projectId } = (await json(await post('/projects', { title: 'Repaint the garage', level: 2 }))).data as { projectId: string };
    expect(resolveProjectId('Repaint the garage', 'a1')).toEqual({ ok: true, id: projectId });
  });
});
