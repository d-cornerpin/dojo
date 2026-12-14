// One question, one door: who may reopen a settled task. The retask door moves a cancelled task through
// the same status writer the status door uses, so the authority rule answers for both.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-retask-cancelled');

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-retask-cancelled');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-retask-cancelled', 'dojo.db'),
  };
});

const { broadcasts, transport, a2a } = vi.hoisted(() => ({
  broadcasts: [] as Array<Record<string, unknown>>,
  transport: [] as string[],
  a2a: [] as Array<{ toAgent?: string; payload?: string; threadId?: string }>,
}));
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: Record<string, unknown>) => { broadcasts.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({
    notifyPrimaryOfInjury: vi.fn(async () => undefined),
    handleMessage: vi.fn(async () => undefined),
    getAgentUptime: () => 0,
  }),
  stopAgent: vi.fn(),
}));
vi.mock('../../agent/a2a-transport.js', () => ({
  deliverA2AMessage: vi.fn(async (env: { toAgent?: string; payload?: string; threadId?: string }) => {
    a2a.push(env);
    return { delivered: true, threadId: env.threadId ?? 't' };
  }),
  makeThreadId: (seed: string) => `thread-${seed}`,
}));
vi.mock('../../agent/model.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agent/model.js')>()),
  callModel: vi.fn(async () => ({ content: '' })),
}));
vi.mock('node:child_process', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:child_process')>();
  const record = (...a: unknown[]): string => { transport.push(JSON.stringify(a)); return ''; };
  return { ...orig, default: { ...orig, execSync: record, execFileSync: record }, execSync: record, execFileSync: record };
});

import { runMigrations } from '../../db/migrations.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
import { seedTrackerTask } from '../../work/__tests__/work-fixture.js';
import { trackerRetask } from '../tools.js';

const OWNER = 'owner@example.test';
const DIRECTIVE = 'The brief went to chat but the task says email; send it by email with the same content.';
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'logs'), { recursive: true });
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  transport.length = 0;
  broadcasts.length = 0;
  a2a.length = 0;
  d.prepare(`INSERT INTO config (key, value) VALUES ('imessage_approved_senders', ?)`)
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true }]));
  d.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('prov-a', 'Cloud Provider', 'openai-compatible', 'api_key')`).run();
  d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id) VALUES ('m-a', 'prov-a', 'Model A', 'model-a')`).run();
  d.prepare(`INSERT INTO agents (id, name, status, model_id, classification) VALUES
    ('helper', 'Helper', 'idle', 'm-a', 'apprentice'), ('pm', 'PM', 'idle', 'm-a', 'sensei')`).run();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

const stateOf = (id: string): string | undefined =>
  (db().prepare('SELECT state FROM work WHERE id = ?').get(id) as { state: string } | undefined)?.state;

describe('a cancelled task is opened again by the same rule the status door uses', () => {
  it('the PM retasks a cancelled task with a worker: it is reopened, not refused', async () => {
    seedTrackerTask(db(), { id: 'task-cancelled', agentId: 'helper', status: 'cancelled', title: 'the price check', closed_at: 1700000000000 } as never);
    const out = await trackerRetask('pm', { task_id: 'task-cancelled', directive: DIRECTIVE });
    expect(out).toMatch(/^\[OK\] Retasked/);
    expect(stateOf('task-cancelled')).not.toBe('abandoned');
  });

  it('a handed-in task is still decided, never retasked', async () => {
    seedTrackerTask(db(), { id: 'task-in', agentId: 'helper', status: 'handed_in', title: 'the venue shortlist' } as never);
    const out = await trackerRetask('pm', { task_id: 'task-in', directive: DIRECTIVE });
    expect(out).toMatch(/handed in/);
  });

  it('a directive of fewer than 30 characters is still refused', async () => {
    seedTrackerTask(db(), { id: 'task-short', agentId: 'helper', status: 'cancelled', title: 'the price check', closed_at: 1700000000000 } as never);
    const out = await trackerRetask('pm', { task_id: 'task-short', directive: 'redo it' });
    expect(out).toMatch(/^Error/);
  });
});
