// The turn of a contact below Open Book names no other chat's work: not in the task list, not in the list of
// what is owed. The owner's turn names all of it.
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
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => 200000,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { assembleContext } from '../assembler.js';
import { insertMessage } from '../message-store.js';
import { resolveOrCreateConversation } from '../conversations.js';

const AGENT = 'agent-named';
const MODEL = 'model-named';
const FRIEND = '+15550003333';
const ASK = 'What is the plan for March?';
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-named-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  vi.stubGlobal('fetch', async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => 'down' }) as unknown as Response);
  const db = mockDb.current;
  db.prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')").run();
  db.prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
    VALUES (?, 'p', 'local', 'Local', 200000, 4096, '["tools"]', 1)`).run(MODEL);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Kept', 'idle', ?, '{}')").run(AGENT, MODEL);
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('imessage_approved_senders', JSON.stringify([
    { address: FRIEND, name: 'Friend', is_primary: false, sharing_level: 'dont_overshare' },
  ]));
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const HERS = 'send the shoot schedule';
const HIS = 'certified letter to the association';

/** A task and a promise, each asked for in `conversationId`. */
const owe = (id: string, conversationId: string, title: string): void => {
  const message = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', conversationId, content: `Please ${title}.` }).id;
  const at = Date.now();
  const add = mockDb.current!.prepare(`INSERT INTO work (id, kind, agent_id, requester, requester_id, conversation_id, root_kind, root_id,
    state, intent, wakes, closes_thread, title, task_kind, source_message_id, opened_at, updated_at, provenance)
    VALUES (?, ?, ?, 'owner', 'owner', ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, 'live')`);
  add.run(`task-${id}`, 'task', AGENT, conversationId, 'tracker', `task-${id}`, 'claimed', 'task', title, 'task', message, at, at);
  add.run(`cmt:${id}`, 'commitment', AGENT, conversationId, 'message', message, 'open', 'commitment', `promise to ${title}`, null, message, at, at);
};

/** What a turn answering `senderId` (the owner when null) is shown of the work board. */
const shownTo = async (senderId: string | null): Promise<string> => {
  const theirs = resolveOrCreateConversation(AGENT, { channel: 'imessage', counterpartyId: FRIEND })!;
  const owner = resolveOrCreateConversation(AGENT, { channel: 'dashboard', counterpartyId: 'owner' })!;
  owe('hers', theirs, HERS);
  owe('his', owner, HIS);
  const conversationId = senderId ? theirs : owner;
  const id = insertMessage({
    agentId: AGENT, role: 'user', conversationId, content: ASK,
    ...(senderId ? { channel: 'imessage', senderId } : { channel: 'dashboard', senderId: 'owner' }),
  }).id;
  const ctx = openTurnContext(AGENT);
  ctx.address = { kind: 'person', isOwner: !senderId, senderId, inboundChannel: senderId ? 'imessage' : 'dashboard', name: 'x' } as never;
  ctx.root = { kind: 'ask', id, sourceMessageId: id, conversationId };
  ctx.conversationId = conversationId;
  ctx.triggerMessageId = id;
  const built = await assembleContext(AGENT, MODEL);
  return JSON.stringify([built.activeTasksLane, built.attemptLedgerLane, built.openCommitmentsLane]);
};

describe("a contact's turn names no other chat's work", () => {
  it("lists the task asked for in their chat and none of the owner's tasks or promises", async () => {
    const seen = await shownTo(FRIEND);
    expect(seen).toContain(HERS);
    expect(seen).not.toContain(HIS);
  });

  it("the owner's turn names all of it", async () => {
    const seen = await shownTo(null);
    expect(seen).toContain(HERS);
    expect(seen).toContain(`promise to ${HIS}`);
  });
});
