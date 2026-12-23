// A memory tagged session_context says where it came from in the SESSION CONTEXT block, the way the pinned
// block one section above already does. An 'agent' memory says nothing extra, so no stored byte moves.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));

vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => 200000,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { createEntry } from '../../vault/store.js';
import { entrySourceFor } from '../../vault/entry-source.js';
import { assembleContext } from '../assembler.js';
import { messageLaneOf } from '../message-lane-tag.js';

const AGENT = 'agent-t71c';
const MODEL = 'model-t71c';
const CONTENT = 'Session note: the boiler is serviced on Tuesday.';
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-session-ctx-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ embedding: [0, 0, 0, 1] }), text: async () => '' } as unknown as Response));
  const db = mockDb.current;
  db.prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')",
  ).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'ds4-local', 'DS4', 200000, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'T71c', MODEL);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'test-embedder' }));
  clearPlatformConfigCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The SESSION CONTEXT block of one assembled turn, as the model reads it. */
const sessionContextBlock = async (): Promise<string> => {
  const built = await assembleContext(AGENT, MODEL);
  return built.messages
    .filter((m) => messageLaneOf(m) === 'lane.vault')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n');
};

describe('a session-context memory says where it came from', () => {
  const asDreamer = (): void => {
    mockDb.current!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('dreamer_agent_id', ?)").run(AGENT);
    clearPlatformConfigCache();
  };

  it('a Dreamer memory tagged session_context reads as saved after the nightly review', async () => {
    asDreamer();
    await createEntry({ agentId: AGENT, type: 'fact', content: CONTENT, tags: ['session_context'], source: entrySourceFor(AGENT, { verbatim: false }) });
    expect(await sessionContextBlock()).toContain(`[fact, from the nightly review] ${CONTENT}`);
  });

  it("an agent's memory tagged session_context reads with no origin words", async () => {
    await createEntry({ agentId: AGENT, type: 'fact', content: CONTENT, tags: ['session_context'], source: entrySourceFor(AGENT, { verbatim: false }) });
    expect(await sessionContextBlock()).toContain(`[fact] ${CONTENT}`);
  });
});
