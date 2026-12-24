// Editing, switching or deleting a model announces a new tool surface, so agents' cached tool lists
// (the speech tool names the current voices) are rebuilt.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { getToolConfigGeneration } from '../../../agent/tool-config-generation.js';
import { configRouter } from '../config.js';

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('px', 'Provider X', 'openai-compatible', 'api_key')").run();
  db.prepare("INSERT INTO models (id, provider_id, name, api_model_id) VALUES ('voice-model', 'px', 'Voice Model', 'px/voice')").run();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

const putCatalog = (voiceCatalog: unknown): Promise<Response> => Promise.resolve(configRouter.request('/models/voice-model/voice-catalog', {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ voiceCatalog }),
}));

describe('a model edit refreshes the tool lists', () => {
  it('setting a voice list bumps the tool-config generation', async () => {
    const before = getToolConfigGeneration();
    const res = await putCatalog([{ id: 'alto', description: 'Warm', gender: 'female' }]);
    expect(res.status).toBe(200);
    expect(getToolConfigGeneration()).toBeGreaterThan(before);
  });

  it('clearing the voice list bumps the tool-config generation', async () => {
    const before = getToolConfigGeneration();
    const res = await putCatalog(null);
    expect(res.status).toBe(200);
    expect(getToolConfigGeneration()).toBeGreaterThan(before);
  });

  it('deleting an unused model bumps the tool-config generation', async () => {
    const before = getToolConfigGeneration();
    const res = await configRouter.request('/models/voice-model', { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(getToolConfigGeneration()).toBeGreaterThan(before);
  });

  it('switching a model off bumps the tool-config generation', async () => {
    const before = getToolConfigGeneration();
    const res = await configRouter.request('/models/disable', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelIds: ['voice-model'] }),
    });
    expect(res.status).toBe(200);
    expect(getToolConfigGeneration()).toBeGreaterThan(before);
  });
});
