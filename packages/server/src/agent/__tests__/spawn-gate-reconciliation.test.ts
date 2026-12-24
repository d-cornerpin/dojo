// `spawnAgent` itself refuses a parent without `can_spawn_agents`, before any agent row lands.
// The granted path still spawns, and both spawn gates answer from the same authority.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { PermissionManifest } from '@dojo/shared';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

vi.mock('../../config/platform.js', () => ({
  isPrimaryAgent: (id: string) => id === 'primary',
  isPMAgent: () => false,
  isHealerAgent: () => false,
  isTrainerAgent: () => false,
  isDreamerAgent: () => false,
  getPrimaryAgentId: () => 'primary',
  getPrimaryAgentName: () => 'Courier',
  getHealerAgentId: () => 'healer',
  getDreamerAgentId: () => 'dreamer',
}));

// handleMessage must return a promise: the positive control chains `.catch()` on its result.
vi.mock('../runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }),
}));
vi.mock('../agent-notice.js', () => ({ postAgentNotice: vi.fn() }));
vi.mock('../../memory/retrieval.js', () => ({ memoryGrep: () => 'No results found' }));
vi.mock('../../memory/message-store.js', () => ({
  insertMessageIfAbsent: vi.fn(),
  insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../vault/archive.js', () => ({ archiveAgentConversation: vi.fn() }));
vi.mock('../../work/tracker-store.js', () => ({
  setTrackerStatus: vi.fn(), patchWork: vi.fn(),
}));
vi.mock('../../work/done/proof.js', () => ({ proofDelivery: vi.fn() }));
vi.mock('../../work/store.js', () => ({ workSettled: vi.fn() }));
vi.mock('../../tracker/liveness.js', () => ({ workerBusy: () => false }));
vi.mock('../main-model-floor.js', () => ({ refuseNonChatModel: () => null, refuseSmallMainModel: () => null, HELPER_MIN_WINDOW: 32_000 }));
vi.mock('../local-model-fit.js', () => ({ refuseUnfitLocalModel: async () => null }));
vi.mock('../../work/tracker-view.js', async (orig) => ({ ...(await orig<object>()), taskScope: () => '1=1', STATE_TO_STATUS_SQL: "'open'" }));

// Stubbed ALLOW so any refusal here can only come from the permission gate.
vi.mock('../../services/resource-monitor.js', () => ({
  canSpawnAgent: () => ({ allowed: true }),
}));

const { spawnAgent } = await import('../spawner.js');

/** A manifest that differs from the default in exactly one field. */
const manifestWith = (over: Partial<PermissionManifest>): string => JSON.stringify({
  file_read: '*', file_write: '*',
  exec_allow: ['*'], exec_deny: [], network_domains: '*',
  max_processes: 10, can_spawn_agents: true, can_assign_permissions: true,
  system_control: [],
  ...over,
});

function seed(parentPermissions: string): void {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY, name TEXT, model_id TEXT, system_prompt_path TEXT, status TEXT,
      config TEXT, created_by TEXT, created_by_kind TEXT, parent_agent TEXT, spawn_depth INTEGER,
      agent_type TEXT, classification TEXT, group_id TEXT, max_runtime INTEGER, timeout_at TEXT,
      permissions TEXT, tools_policy TEXT, equipped_techniques TEXT, task_id TEXT,
      charter TEXT, always_loaded_tools TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
  `);
  db.prepare(
    `INSERT INTO agents (id, name, model_id, spawn_depth, status, created_by, permissions)
     VALUES ('parent', 'Parent', 'deepseek', 1, 'idle', 'courier', ?)`,
  ).run(parentPermissions);
  mockDb.current = db;
}

const agentCount = (): number =>
  (mockDb.current!.prepare('SELECT COUNT(*) AS n FROM agents').get() as { n: number }).n;

const spawnParams = {
  parentId: 'parent',
  name: 'Worker',
  systemPrompt: 'do the thing',
  timeout: 600,
};

describe('RULING P5-R2 — the AUTHORITATIVE gate bites end to end, through the spawner', () => {
  beforeEach(() => { mockDb.current = null; });

  it('⚠ A PARENT WITHOUT `can_spawn_agents` IS REFUSED BY `spawnAgent` ITSELF', () => {
    seed(manifestWith({ can_spawn_agents: false }));
    return expect(spawnAgent(spawnParams)).rejects.toThrow(/Spawn denied/);
  });

  it('and NO agent row is written — the refusal precedes the INSERT', () => {
    seed(manifestWith({ can_spawn_agents: false }));
    return expect(spawnAgent(spawnParams)).rejects.toThrow().then(() => {
      expect(agentCount(), 'only the parent may exist').toBe(1);
    });
  });

  it('a refused always-loaded list leaves no half-made agent either', async () => {
    seed(manifestWith({ can_spawn_agents: true }));
    await expect(spawnAgent({ ...spawnParams, alwaysLoadedTools: 'file_read' })).rejects.toThrow(/must be an array/);
    expect(agentCount(), 'only the parent may exist').toBe(1);
  });

  it('THE POSITIVE CONTROL: a parent WITH the grant still spawns', async () => {
    seed(manifestWith({ can_spawn_agents: true }));
    const result = await spawnAgent(spawnParams);
    expect(result.name).toBe('Worker');
    expect(agentCount(), 'the parent and the new child').toBe(2);
  });

  it('the refusal names the rule, so the caller can act on it', async () => {
    seed(manifestWith({ can_spawn_agents: false }));
    await expect(spawnAgent(spawnParams)).rejects.toThrow(/not permitted|spawn/i);
  });

  it('the two gates answer from the SAME authority — they cannot disagree', async () => {
    // Both gates decide through `authorizeSpawn`; `grantFor` re-projects a stale fingerprint, so the
    // pure grant matches the stored row grant.
    const { authorizeSpawn } = await import('../brokers/index.js');
    const { grantForManifest } = await import('../brokers/grants.js');
    for (const can_spawn_agents of [true, false]) {
      const manifest = JSON.parse(manifestWith({ can_spawn_agents })) as PermissionManifest;
      const grant = grantForManifest('parent', manifest);
      expect(authorizeSpawn(grant).allowed, `can_spawn_agents=${can_spawn_agents}`).toBe(can_spawn_agents);
    }
  });
});
