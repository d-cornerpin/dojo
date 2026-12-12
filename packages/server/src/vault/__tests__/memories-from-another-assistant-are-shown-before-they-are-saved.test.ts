// Memories brought in from another assistant: the read route shows the fact lines, the save route keeps them as the owner's own.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => {
  let n = 0;
  return {
    generateEmbedding: async () => { const v = new Float32Array(8); v[n++ % 8] = 1; return v; },
    isEmbeddingBackendUnavailable: () => false,
    warnEmbeddingBackendAbsentOnce: () => undefined,
    queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
  };
});
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogLevel: noop, setLogBroadcast: noop, setLogScrub: noop,
    readLogEntries: () => [], readLogFiles: () => [],
  };
});
vi.mock('../../agent/model.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/model.js')>()),
  callModel: vi.fn(),
}));

import { runMigrations } from '../../db/migrations.js';
import { callModel, type ModelCallResult } from '../../agent/model.js';
import { vaultRouter } from '../../gateway/routes/vault.js';

const PRIMARY = 'main';
const db = (): Database.Database => mockDb.current!;
const model = vi.mocked(callModel);
const count = (): number => (db().prepare('SELECT COUNT(*) AS c FROM vault_entries').get() as { c: number }).c;
const stored = (): Array<{ agent_id: string; source: string }> =>
  db().prepare('SELECT agent_id, source FROM vault_entries ORDER BY created_at, id').all() as never;

/** The owner's agent on one model; `contextWindow` is the writer's window for that model. */
function seedAgent(contextWindow = 32768): void {
  db().prepare("INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at) VALUES ('prov', 'P', 'anthropic', 'agent-sdk', 1, datetime('now'), datetime('now'))").run();
  db().prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at) VALUES ('m', 'prov', 'M', 'sonnet', '[\"text\",\"tools\",\"vision\"]', ?, 4096, 1, datetime('now'), datetime('now'))").run(contextWindow);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at) VALUES (?, 'The Agent', 'm', 'working', '{}', datetime('now'), datetime('now'))").run(PRIMARY);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(PRIMARY);
}

function post(path: string, body: unknown): Promise<Response> {
  return vaultRouter.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as Promise<Response>;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  model.mockReset();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('memories brought in from another assistant', () => {
  it('reading the paste answers with the fact lines and the vault holds nothing new', async () => {
    seedAgent();
    model.mockResolvedValue({ content: [
      '- fact: The owner works from a standing desk',
      'preference: The owner prefers meetings before noon',
      '* Event: The owner moved house in spring',
      '## What the notes leave out',
      'chatter: the assistant was helpful',
    ].join('\n') } as ModelCallResult);

    const res = await post('/import/read', { text: 'The owner works from a standing desk. Meetings before noon are preferred.' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: { facts: [
      { type: 'fact', content: 'The owner works from a standing desk' },
      { type: 'preference', content: 'The owner prefers meetings before noon' },
      { type: 'event', content: 'The owner moved house in spring' },
    ] } });
    expect(count()).toBe(0);
  });

  it('saving keeps the facts the owner left ticked as his own memories', async () => {
    seedAgent();
    const res = await post('/import/save', { facts: [
      { type: 'fact', content: 'The owner works from a standing desk' },
      { type: 'preference', content: 'The owner prefers meetings before noon' },
    ] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: { saved: 2, skipped: 0 } });
    expect(stored()).toEqual([
      { agent_id: 'manual', source: 'owner' },
      { agent_id: 'manual', source: 'owner' },
    ]);
  });

  it('a fact of a type that is not a vault type is refused with 400 and nothing is saved', async () => {
    seedAgent();
    const res = await post('/import/save', { facts: [{ type: 'opinion', content: 'The owner likes tea' }] });
    expect(res.status).toBe(400);
    expect(count()).toBe(0);
  });

  it('an empty paste is refused with 400 and no model is called', async () => {
    seedAgent();
    const res = await post('/import/read', { text: '' });
    expect(res.status).toBe(400);
    expect(model).not.toHaveBeenCalled();
    expect(count()).toBe(0);
  });
});
