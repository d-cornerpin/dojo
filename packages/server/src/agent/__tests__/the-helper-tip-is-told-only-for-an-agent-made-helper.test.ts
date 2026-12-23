// The helper tip is about an agent making a helper: the `spawn_agent` tool tells it, a direct `spawnAgent`
// call (the first-run profile bootstrap's engine worker) does not, so the owner's one tip is never spent on the engine.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
const frames = vi.hoisted(() => [] as Array<{ error?: string; cardKey?: string }>);
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: object) => { frames.push(f); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({
  enforceModelCapabilities: vi.fn(),
  injectAttachmentBlocks: vi.fn(),
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}), getAgentUptime: () => 0 }),
  stopAgent: vi.fn(),
}));

import { runMigrations } from '../../db/migrations.js';
import { toldAtMs } from '../../healer/owner-notices.js';
import { spawnAgent } from '../spawner.js';
import { agentsHandlers } from '../tools/cat/agents.js';

// The manifest of a main agent that may spawn: the spawn gate reads `can_spawn_agents` off it.
const SPAWNER_MANIFEST = { file_read: '*', file_write: '*', exec_allow: ['*'], exec_deny: [], network_domains: '*', max_processes: 5, can_spawn_agents: true, can_assign_permissions: true, system_control: [] };
const helperTips = () => frames.filter((f) => f.cardKey === 'tip:helper');

beforeEach(() => {
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations(db);
  db.prepare("INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at) VALUES ('prov', 'Prov', 'openai', 'api_key', 1, datetime('now'), datetime('now'))").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
    VALUES ('mdl', 'prov', 'Mdl', 'mdl-1', '["chat","tools"]', 128000, 8192, 1, 0, 1, datetime('now'), datetime('now'))`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification, permissions, spawn_depth, created_by) VALUES ('main', 'Main', 'mdl', 'idle', '{}', 'sensei', ?, 0, 'system')")
    .run(JSON.stringify(SPAWNER_MANIFEST));
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'main')").run();
  frames.length = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the helper tip', () => {
  it('is not told by a `spawnAgent` call of its own, the way the first-run bootstrap makes one', async () => {
    await spawnAgent({ parentId: 'main', name: 'Dreamer', systemPrompt: 'Split the profile in two.' });
    expect(toldAtMs('tip:helper')).toBeNull();
    expect(helperTips()).toHaveLength(0);
  });

  it('is told once, naming the helper, when an agent makes one through the tool', async () => {
    await spawnAgent({ parentId: 'main', name: 'Dreamer', systemPrompt: 'Split the profile in two.' });
    const out = await agentsHandlers['spawn_agent']!({ agentId: 'main', args: { name: 'Clerk', system_prompt: 'File receipts.', timeout_minutes: 10, auto_start: false } } as never);
    expect(out.isError, out.content).toBeFalsy();
    expect(toldAtMs('tip:helper')).not.toBeNull();
    expect(helperTips()).toHaveLength(1);
    expect(helperTips()[0].error).toContain('Clerk');
  });
});
