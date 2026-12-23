// The Project Only scope reads its own line, not the chat ranking's: a row must clear that line against the
// contact's description to be put in front of the agent on that contact's turn.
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
  getContextWindow: () => CONTEXT_WINDOW,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { createEntry } from '../../vault/store.js';
import { assembleContext } from '../assembler.js';
import { insertMessage } from '../message-store.js';
import { inboundIMessageText } from '../../tools/inbound-fences.js';

const AGENT = 'agent-proj';
const MODEL = 'model-proj';
const CONTEXT_WINDOW = 200000;

const CONTACT = '+15550001111';
const DESCRIPTION = 'spring campaign';
const ASK = 'what is the plan for the pier?';
const MEMORY_A = 'The invoice for the permit arrives next week.';
const MEMORY_B = 'The pier deposit was paid in full.';

/** Fixed three-number vectors by text: A scores ~0.41 against the description and ~0.91 against the ask,
 *  B scores 0.60 and 0.80. Any other text scores 0 against everything. The ask is matched first: a contact's
 *  turn queries with the description anchored in front of the ask, and that query must still read as the ask. */
const VECTORS: Array<[string, number[]]> = [
  [ASK, [0, 1, 0]],
  [DESCRIPTION, [1, 0, 0]],
  [MEMORY_A, [0.4, 0.9, 0]],
  [MEMORY_B, [0.6, 0.8, 0]],
];

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-proj-line-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const prompt = String(JSON.parse(init.body).prompt);
    const embedding = VECTORS.find(([text]) => prompt.includes(text))?.[1] ?? [0, 0, 1];
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  const db = mockDb.current;
  db.prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')",
  ).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'ds4-local', 'DS4', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, CONTEXT_WINDOW);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'Proj', MODEL);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('imessage_approved_senders', JSON.stringify([
    { address: CONTACT, name: 'Coordinator', description: DESCRIPTION, is_primary: false, sharing_level: 'project_only' },
    { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
  ]));
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('the Project Only scope has its own line', () => {
  /** One assembled turn served by `senderId` (null = the owner); returns its recall text. */
  const turnFor = async (senderId: string | null, conversationId: string): Promise<string> => {
    const id = (senderId
      ? insertMessage({
          agentId: AGENT, role: 'user', channel: 'imessage', senderId, authorized: true,
          content: '[SOURCE: IMESSAGE FROM x] ' + inboundIMessageText(false, 'x', ASK),
        })
      : insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: ASK })).id;
    const ctx = openTurnContext(AGENT);
    ctx.address = (senderId
      ? { kind: 'person', isOwner: false, senderId, inboundChannel: 'imessage', name: 'Coordinator' }
      : { kind: 'person', isOwner: true, inboundChannel: 'dashboard' }) as never;
    ctx.root = { kind: 'ask', id, sourceMessageId: id, conversationId: null };
    ctx.conversationId = conversationId;
    const built = await assembleContext(AGENT, MODEL);
    endTurnContext(AGENT);
    return built.recallLane ?? '';
  };

  /** A scores 0.97 against B, so B is saved as distinct or it supersedes A. */
  const plant = async (): Promise<void> => {
    await createEntry({ agentId: AGENT, type: 'fact', content: MEMORY_A });
    await createEntry({ agentId: AGENT, type: 'fact', content: MEMORY_B, distinct: true });
  };

  it('a Project Only turn leaves out the memory scoring between the two lines', async () => {
    await plant();
    const text = await turnFor(CONTACT, 'conv-po');
    expect(text).toContain(MEMORY_B);
    expect(text).not.toContain(MEMORY_A);
  });

  it("the owner's turn holds both memories", async () => {
    await plant();
    const text = await turnFor(null, 'conv-owner');
    expect(text).toContain(MEMORY_A);
    expect(text).toContain(MEMORY_B);
  });
});
