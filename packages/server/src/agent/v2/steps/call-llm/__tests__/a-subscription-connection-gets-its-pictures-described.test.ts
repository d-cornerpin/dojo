// A Claude subscription connection carries text only, so a picture for its model goes through the picture describer (or
// the honest note) even when the model is listed as able to see.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../../../db/migrations.js';
import { enforceModelCapabilities } from '../vision-gate.js';
import { modelsRouter } from '../../../../../gateway/routes/models.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  for (const auth of ['agent-sdk', 'api_key']) {
    mockDb.current.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES (?, ?, 'anthropic', ?)").run(auth, auth, auth);
    mockDb.current.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities) VALUES (?, ?, 'M', 'claude-m', 1, '["tools","vision","thinking"]')`).run(`m-${auth}`, auth);
  }
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('a', 'Primary', 'idle')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const sent = async (modelId: string): Promise<string> => {
  const messages = [{ role: 'user' as const, content: [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'aGk=' } }] }];
  await enforceModelCapabilities('a', modelId, messages);
  return JSON.stringify(messages);
};

describe('a picture for a model on a Claude subscription', () => {
  it('never goes on as a picture, and the agent is told', async () => {
    const out = await sent('m-agent-sdk');
    expect(out).not.toContain('"image"');
    expect(out).toContain('does NOT support vision input');
  });

  it('goes on as a picture with an API key', async () => {
    expect(await sent('m-api_key')).toContain('"image"');
  });

  it('is not listed in Settings as able to see', async () => {
    const { data } = await (await modelsRouter.request('/models')).json() as { data: Array<{ id: string; capabilities: string[] }> };
    expect(data.filter((m) => m.capabilities.includes('vision')).map((m) => m.id)).toEqual(['m-api_key']);
  });
});
