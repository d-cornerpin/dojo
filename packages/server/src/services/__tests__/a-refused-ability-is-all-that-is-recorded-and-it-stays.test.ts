// A provider's refusal proves one thing: the model does not do that. Nothing else is claimed for it, and a later
// look at the model does not bring the refused ability back.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { getModelCapabilities, lacksCapability, probeAndStoreCapabilities, removeCapability } from '../capabilities.js';
import { mayBeAbleToSee } from '../../router/standing-filters.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p', 'P', 'ollama', 'none', 'http://example.com')").run();
  mockDb.current.prepare("INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities) VALUES ('m', 'p', 'M', 'm', 1, '[]')").run();
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

const serverSays = (capabilities: string[]) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ capabilities })));

it('of a model nothing is known about, only the refused ability is recorded', () => {
  expect(removeCapability('m', 'vision')).toBe(true);
  expect(getModelCapabilities('m')).toEqual([]);
  expect(mayBeAbleToSee('m')).toBe(false);
  expect(lacksCapability('m', 'tools')).toBe(false);
  expect(removeCapability('m', 'vision')).toBe(false);
});

it.each([['unknown', '[]'], ['known', '["tools","vision"]']])('a re-check of a model whose abilities were %s leaves the refused one off', async (_was, stored) => {
  mockDb.current!.prepare("UPDATE models SET capabilities = ? WHERE id = 'm'").run(stored);
  removeCapability('m', 'vision');
  serverSays(['vision', 'tools']);
  await probeAndStoreCapabilities('m');
  expect(getModelCapabilities('m')).toEqual(['tools']);
  expect(mayBeAbleToSee('m')).toBe(false);
});
