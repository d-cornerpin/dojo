// A project reports the agent that works it, so a project the owner made reads as the main agent's.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: () => undefined }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));
vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache, getPrimaryAgentId } from '../../config/platform.js';
import { createProject, listProjects } from '../schema.js';
import { createServer } from '../../gateway/server.js';

const app = createServer().app;
const auth = { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}`, 'content-type': 'application/json' };

describe('a project names the agent working it', () => {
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

  it('reads the owner\'s dashboard project as worked by the main agent', async () => {
    const res = await app.request('/api/tracker/projects', {
      method: 'POST', headers: auth, body: JSON.stringify({ title: 'Repaint the garage', level: 1 }),
    });
    const { projectId } = ((await res.json()) as { data: { projectId: string } }).data;
    expect(listProjects().find((p) => p.id === projectId)).toMatchObject({ createdBy: 'user', workerId: getPrimaryAgentId() });
  });

  it('reads an agent\'s own project as worked by that agent', () => {
    const { projectId } = createProject({
      title: 'Sort the files', level: 1, createdBy: 'a2',
      origin: { kind: null, sourceMessageId: null, turn: null, convKey: null },
    });
    expect(listProjects().find((p) => p.id === projectId)).toMatchObject({ createdBy: 'a2', workerId: 'a2' });
  });
});
