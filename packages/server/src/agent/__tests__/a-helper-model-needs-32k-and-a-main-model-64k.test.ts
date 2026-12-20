// The floor depends on the question: a helper started through the spawn door needs 32K, a main model still needs 64K.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../permissions.js', async (orig) => ({ ...(await orig<typeof import('../permissions.js')>()), checkPermission: () => ({ allowed: true }) }));
vi.mock('../../services/resource-monitor.js', () => ({ canSpawnAgent: () => ({ allowed: true }) }));
const primary = vi.hoisted(() => ({ id: 'someone-else' }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === primary.id, getPrimaryAgentId: () => primary.id,
}));

import { runMigrations } from '../../db/migrations.js';
import { spawnAgent } from '../spawner.js';
import { refuseAgentModel } from '../main-model-floor.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  mockDb.current.prepare("INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('cloud', 'Cloud', 'anthropic', 'api_key', 1)").run();
  const model = (id: string, window: number): void => {
    mockDb.current!.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
      VALUES (?, 'cloud', ?, ?, '["chat","tools"]', ?, 1)`).run(id, id, id, window);
  };
  model('m-parent', 128_000);
  model('m-40k', 40_000);
  model('m-20k', 20_000);
  model('m-31999', 31_999);
  model('m-32k', 32_000);
  mockDb.current.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('parent', 'Parent', 'm-parent', 'idle', '{}')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; primary.id = 'someone-else'; });

const spawn = (modelId: string): Promise<unknown> =>
  spawnAgent({ parentId: 'parent', name: 'Helper', systemPrompt: 'Sort files.', modelId } as never);
const children = (): { n: number } =>
  mockDb.current!.prepare("SELECT COUNT(*) AS n FROM agents WHERE id != 'parent'").get() as { n: number };

describe('a helper model needs 32K and a main model 64K', () => {
  it('a helper starts on a 40K model a main model could not use', async () => {
    await spawn('m-40k');
    expect(children()).toEqual({ n: 1 });
  });

  it('a helper on a 20K model is refused with the helper sentence', async () => {
    await expect(spawn('m-20k')).rejects.toThrow(/Spawn denied.*32K/);
    expect(children()).toEqual({ n: 0 });
  });

  it('the main model door still refuses a 40K model with the 64K sentence', async () => {
    expect(await refuseAgentModel('m-40k')).toContain('64K');
  });

  it('a helper on 31,999 is refused; on exactly 32,000 it starts', async () => {
    await expect(spawn('m-31999')).rejects.toThrow(/Spawn denied/);
    await spawn('m-32k');
    expect(children()).toEqual({ n: 1 });
  });
});
