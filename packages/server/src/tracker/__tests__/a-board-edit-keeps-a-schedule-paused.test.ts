// A schedule the agent or the owner paused stays paused when the owner saves the task on the board; only a resume
// or the resume time ends the pause. Through the tracker PUT route.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-finished-sched-test', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/access/read.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/access/read.js')>()),
  toolCategoryGranted: () => true,
}));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()),
  getPrimaryAgentId: () => 'primary',
}));

import { runMigrations } from '../../db/migrations.js';
import { trackerHandlers } from '../../agent/tools/cat/tracker.js';
import { trackerRouter } from '../../gateway/routes/tracker.js';

const AGENT = 'agent-finished';
type Out = { content: string; isError: boolean };
const call = async (key: string, args: Record<string, unknown>): Promise<Out> =>
  (trackerHandlers[key] as (ctx: unknown) => Promise<Out>)({ agentId: AGENT, args });
const db = (): Database.Database => mockDb.current!;
const row = (id: string) => db().prepare(
  'SELECT state, schedule_status, next_run_at, is_paused, repeat_interval, scheduled_start FROM work WHERE id = ?',
).get(id) as { state: string; schedule_status: string; next_run_at: number | null; is_paused: number; repeat_interval: number | null; scheduled_start: number | null };

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare(`INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('local','Local','openai-compatible','http://127.0.0.1:1/v1','none',1,datetime('now'),datetime('now'))`).run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m1','local','M','m','["text"]',8192,1024,1,datetime('now'),datetime('now'))`).run();
  db().prepare(`INSERT INTO agents (id, name, model_id, status, config, spawn_depth, created_by, created_at, updated_at)
    VALUES (?, 'Worker', 'm1', 'idle', '{}', 1, 'owner', datetime('now'), datetime('now'))`).run(AGENT);
});

describe('a board edit keeps a schedule paused', () => {
  it('a paused schedule saved from the board with a new time stays paused; its next run is still worked out', async () => {
    const out = await call('work_open:task', {
      title: 'Weekly digest', goal: 'digest sent', allow_duplicate: true,
      scheduled_start: new Date(Date.now() + 3_600_000).toISOString(), repeat_interval: 1, repeat_unit: 'days',
    });
    const id = /task_id=([0-9a-f-]{36})/.exec(out.content)![1];
    expect((await call('work_schedule:pause', { action: 'pause', task_id: id, reason: 'away this week' })).isError).toBe(false);
    const res = await trackerRouter.request(`/tasks/${id}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scheduled_start: new Date(Date.now() + 2 * 3_600_000).toISOString(), repeat_interval: 2, repeat_unit: 'days' }),
    });
    expect(res.status).toBe(200);
    const r = row(id);
    expect(r).toMatchObject({ schedule_status: 'paused', is_paused: 1, repeat_interval: 2 });
    expect(r.next_run_at!).toBeGreaterThan(Date.now());
  });
});
