// The Dreaming and Healing cards read their model from these doors. With none ever chosen, the answer is the model
// the agent was made on and still runs on, not Auto and not the main agent's model of today.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.mock('../../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogBroadcast: noop, readLogEntries: () => [],
  };
});

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-never-chosen-model', 'dojo.db'),
  };
});
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }),
}));

import { runMigrations } from '../../../db/migrations.js';
import { healerRouter } from '../healer.js';
import { vaultRouter } from '../vault.js';
import * as coldImport1 from '../../../config/platform.js';
import { ensureDreamerAgentRunning } from '../../../vault/dreamer-agent.js';
import { ensureHealerAgentRunning } from '../../../healer/healer-agent.js';

const db = (): Database.Database => mockDb.current!;

const seedModel = (id: string, window: number | null): void => {
  db().prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window,
                        max_output_tokens, is_enabled, created_at, updated_at)
    VALUES (?, 'local', ?, ?, '["text"]', ?, 1024, 1, datetime('now'), datetime('now'))
  `).run(id, `Model ${id}`, id, window);
};
const seedAgent = (id: string, modelId: string, parent: string | null = null): void => {
  db().prepare(`
    INSERT INTO agents (id, name, model_id, status, config, spawn_depth, parent_agent, created_by, created_at, updated_at)
    VALUES (?, ?, ?, 'idle', '{}', 0, ?, 'owner', datetime('now'), datetime('now'))
  `).run(id, id, modelId, parent);
};
const setConfig = (k: string, v: string): void => {
  db().prepare(`INSERT INTO config (key, value, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, v);
};
beforeEach(async () => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  d.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('local', 'Local', 'openai-compatible', 'http://127.0.0.1:1/v1', 'none', 1, datetime('now'), datetime('now'))
  `).run();
  seedModel('big', 128_000);
  seedModel('wide', 128_000);
  setConfig('setup_completed', 'true');
  setConfig('primary_agent_id', 'main-agent');
  setConfig('healer_agent_id', 'healer-agent');
  setConfig('dreamer_agent_id', 'dreamer-agent');
  seedAgent('main-agent', 'big');
  coldImport1.clearPlatformConfigCache();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

const named = async (res: Response | Promise<Response>): Promise<{ modelId: string | null; providerSharedWithPrimary?: boolean }> =>
  ((await (await res).json()) as { data: { modelId: string | null; providerSharedWithPrimary?: boolean } }).data;
const runsOn = (id: string): string | undefined =>
  (db().prepare('SELECT model_id FROM agents WHERE id = ?').get(id) as { model_id: string } | undefined)?.model_id;

describe('a service agent whose model was never chosen', () => {
  it.each([
    ['the Dreamer', ensureDreamerAgentRunning, () => vaultRouter.request('/dream/config'), 'dreamer-agent'],
    ['the Healer', ensureHealerAgentRunning, () => healerRouter.request('/config'), 'healer-agent'],
  ])('%s is named on the model it runs on, also after the main agent moves', async (_who, make, read, agent) => {
    make();
    db().prepare("UPDATE agents SET model_id = 'wide' WHERE id = 'main-agent'").run();
    expect(runsOn(agent)).toBe('big');
    expect((await named(read())).modelId).toBe('big');
  });

  it('is judged for a shared service by the model the Healer runs on', async () => {
    ensureHealerAgentRunning();
    db().prepare("UPDATE agents SET model_id = 'auto' WHERE id = 'healer-agent'").run();
    expect((await named(healerRouter.request('/config'))).providerSharedWithPrimary).toBe(false);
  });

  it('is named by no model before the agent is made', async () => {
    expect((await named(vaultRouter.request('/dream/config'))).modelId).toBeNull();
    expect((await named(healerRouter.request('/config'))).modelId).toBeNull();
  });
});
