// A task the owner gives to another agent on the board: the new one is woken for it, the old one is told to stop.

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
import { openTrackerTask } from '../../../work/tracker-store.js';
import { createServer } from '../../server.js';

const app = createServer().app;
const auth = { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}`, 'content-type': 'application/json' };
const give = (id: string, body: object) => app.request(`/api/tracker/tasks/${id}`, { method: 'PUT', headers: auth, body: JSON.stringify(body) });
const heard = (agentId: string): string[] =>
  (mockDb.current!.prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '%Water the plants%'").all(agentId) as Array<{ content: string }>)
    .map((r) => r.content);
const task = (status: 'on_deck' | 'in_progress'): string => openTrackerTask({
  title: 'Water the plants', status, assignedTo: 'a1', createdBy: 'a1',
  origin: { kind: 'user_direct', sourceMessageId: null, turn: null, convKey: null },
});

describe('a task moved on the board tells both agents', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    for (const id of ['a1', 'a2']) {
      mockDb.current.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, ?, NULL, 'idle', '{}')").run(id, id);
    }
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('wakes the new agent and tells the one working on it to stop', async () => {
    expect((await give(task('in_progress'), { assignedTo: 'a2' })).status).toBe(200);
    await vi.waitFor(() => expect(heard('a2')).toEqual([expect.stringContaining('the owner gave you the task')]));
    expect(heard('a1')).toEqual([expect.stringContaining('Stop working on it.')]);
  });

  it('has nobody to stop for a task not yet started', async () => {
    expect((await give(task('on_deck'), { assignedTo: 'a2' })).status).toBe(200);
    await vi.waitFor(() => expect(heard('a2')).toHaveLength(1));
    expect(heard('a1')).toEqual([]);
  });

  it('wakes nobody for a task the same Save puts on hold', async () => {
    expect((await give(task('on_deck'), { assignedTo: 'a2', status: 'paused' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(heard('a2')).toEqual([]);
  });
});
