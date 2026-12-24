// The project status an agent reads names a held step paused or blocked, never in progress.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { trackerHandlers } from '../../agent/tools/cat/tracker.js';
import { createProject, getProject } from '../schema.js';
import { setHold } from '../../work/done/hold.js';

const AGENT = 'agent-planner';
type Out = { content: string; isError: boolean };

describe('a held step is not told as in progress', () => {
  it('counts it apart and lists it by its hold', async () => {
    const db = new Database(':memory:');
    mockDb.current = db;
    runMigrations();
    db.prepare(`INSERT INTO agents (id, name, status, classification) VALUES (?, 'Planner', 'idle', 'sensei')`).run(AGENT);
    const { projectId } = createProject({
      title: 'Sort the post', level: 2, createdBy: AGENT, origin: { kind: null, sourceMessageId: null, turn: null, convKey: null },
      tasks: ['Open', 'Wait', 'File'].map((title) => ({ title, assignedTo: AGENT })),
    });
    const [, wait, file] = getProject(projectId)!.tasks;
    expect(setHold(wait.id, 'paused', 'waiting for a reply', AGENT).ok).toBe(true);
    expect(setHold(file.id, 'blocked', 'no access', AGENT).ok).toBe(true);

    const out = await (trackerHandlers['work_update:get'] as (ctx: unknown) => Promise<Out>)(
      { agentId: AGENT, args: { action: 'get', project_id: projectId } });

    expect(out.content).toContain('In Progress: 1');
    expect(out.content).toContain('Paused: 1');
    expect(out.content).toContain('Blocked: 1');
    expect(out.content).toContain('[in_progress] Open');
    expect(out.content).toContain('[paused] Wait');
    expect(out.content).toContain('[blocked] File');
  });
});
