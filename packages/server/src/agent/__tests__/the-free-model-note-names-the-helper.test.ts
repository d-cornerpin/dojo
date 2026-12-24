// The main agent's chat names the helper that moved to a free model by its name, never by its id.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { redirectToAFreeModel } from '../budget-redirect.js';

const HELPER = '3f0c1d5e-0000-4000-8000-000000000001';
beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('local', 'Local', 'ollama', 'http://localhost:11434', 'none', 1)").run();
  mockDb.current.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, input_cost_per_m, output_cost_per_m, is_enabled)
    VALUES ('m-free', 'local', 'Free', 'free', '["chat","tools"]', 131072, 0, 0, 1)`).run();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Main', 'idle')").run(getPrimaryAgentId());
  mockDb.current.prepare("INSERT INTO agents (id, name, status, parent_agent) VALUES (?, 'Clerk', 'idle', ?)").run(HELPER, getPrimaryAgentId());
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

it('names the helper', async () => {
  const check = { allowed: false, dailySpend: 5, dailyLimit: 5, freeModelFallbacks: [{ modelId: 'm-free', modelName: 'Free', providerId: 'local' }] };
  await redirectToAFreeModel({ agentId: HELPER, modelId: 'm-paid', purpose: 'agent_turn' } as never, check as never, async () => ({ content: 'ok' }) as never);
  const note = mockDb.current!.prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'system'").pluck().get(getPrimaryAgentId()) as string;
  expect(note).toContain('Agent "Clerk" switched to free model');
});
