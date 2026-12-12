// Notes pasted from another assistant are read into fact lines, and those facts become the owner's own memories.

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
import { readImportedFacts, saveImportedFacts } from '../import.js';

const PRIMARY = 'main';
const KEY = `The deploy token is ghp_${'a1'.repeat(12)}`;
const db = (): Database.Database => mockDb.current!;
const model = vi.mocked(callModel);
const count = (): number => (db().prepare('SELECT COUNT(*) AS c FROM vault_entries').get() as { c: number }).c;
// rowid is the true insertion order: created_at has only second precision and ids are random uuids, so ordering by them flips between runs.
const stored = (): Array<{ type: string; content: string }> =>
  db().prepare('SELECT type, content FROM vault_entries ORDER BY rowid').all() as never;

/** The owner's agent on one model; `contextWindow` is the writer's window for that model. */
function seedAgent(contextWindow = 32768): void {
  db().prepare("INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at) VALUES ('prov', 'P', 'anthropic', 'agent-sdk', 1, datetime('now'), datetime('now'))").run();
  db().prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at) VALUES ('m', 'prov', 'M', 'sonnet', '[\"text\",\"tools\",\"vision\"]', ?, 4096, 1, datetime('now'), datetime('now'))").run(contextWindow);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at) VALUES (?, 'The Agent', 'm', 'working', '{}', datetime('now'), datetime('now'))").run(PRIMARY);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(PRIMARY);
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

describe('notes pasted from another assistant', () => {
  it('are read into the fact lines only, and nothing is saved yet', async () => {
    seedAgent();
    model.mockResolvedValue({ content: [
      '- fact: The owner works from a standing desk',
      'preference: The owner prefers meetings before noon',
      '* Event: The owner moved house in spring',
      '## What the notes leave out',
      'chatter: the assistant was helpful',
    ].join('\n') } as ModelCallResult);

    const out = await readImportedFacts('The owner works from a standing desk. Meetings before noon are preferred.');
    expect(out).toEqual({ ok: true, facts: [
      { type: 'fact', content: 'The owner works from a standing desk' },
      { type: 'preference', content: 'The owner prefers meetings before noon' },
      { type: 'event', content: 'The owner moved house in spring' },
    ] });
    expect(count()).toBe(0);
  });

  it('are saved as the owner\'s own memories', async () => {
    seedAgent();
    const out = await saveImportedFacts([
      { type: 'fact', content: 'The owner works from a standing desk' },
      { type: 'preference', content: 'The owner prefers meetings before noon' },
    ]);
    expect(out).toEqual({ saved: 2, skipped: 0 });
    expect(stored().map((r) => r.content)).toEqual([
      'The owner works from a standing desk', 'The owner prefers meetings before noon',
    ]);
    expect(db().prepare("SELECT DISTINCT agent_id, source FROM vault_entries").all()).toEqual([{ agent_id: 'manual', source: 'owner' }]);
  });

  it('a line holding a key is skipped, and the rest still save', async () => {
    seedAgent();
    const out = await saveImportedFacts([
      { type: 'fact', content: KEY },
      { type: 'note', content: 'The owner walks at dawn' },
    ]);
    expect(out).toEqual({ saved: 1, skipped: 1 });
    expect(stored().map((r) => r.content)).toEqual(['The owner walks at dawn']);
  });

  it('a paste too long for the writer is refused, and no model is called', async () => {
    seedAgent(8192);
    model.mockResolvedValue({ content: 'fact: nothing' } as ModelCallResult);
    const out = await readImportedFacts('note: the owner drinks tea in the morning\n'.repeat(4000));
    expect(out).toEqual({ ok: false, error: 'This is too long to read at once. Paste it in parts.' });
    expect(model).not.toHaveBeenCalled();
  });
});
