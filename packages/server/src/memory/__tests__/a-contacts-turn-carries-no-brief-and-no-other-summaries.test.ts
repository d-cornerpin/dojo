// A turn that answers a contact below Open Book carries no daily brief, no scratchpad and no summary of another
// conversation; a Project Only turn carries no task asked for elsewhere. A contact's call keeps to their summary.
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
import { createLeafSummary } from '../dag.js';
import { createTask } from '../../tracker/schema.js';
import { inboundIMessageText } from '../../tools/inbound-fences.js';

const AGENT = 'agent-kept';
const MODEL = 'model-kept';
const ONLY = '+15550001111';
const FRIEND = '+15550003333';
const OPEN = '+15550004444';
const ASK = 'What is the plan for March?';
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-kept-'));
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
    { address: ONLY, name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
    { address: FRIEND, name: 'Friend', is_primary: false, sharing_level: 'dont_overshare' },
    { address: OPEN, name: 'Partner', is_primary: false, sharing_level: 'open_book' },
  ]));
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const conversation = (channel: string, address: string): string =>
  resolveOrCreateConversation(AGENT, { channel, counterpartyId: address })!;

const text = (senderId: string, conversationId: string, words: string): string => insertMessage({
  agentId: AGENT, role: 'user', channel: 'imessage', senderId, authorized: true, conversationId,
  content: '[SOURCE: IMESSAGE FROM x] ' + inboundIMessageText(false, 'x', words),
}).id;

const PLANTED = {
  brief: 'BRIEF-WORDS: the anniversary dinner is on Friday.',
  pad: 'PAD-WORDS: book the flight.',
  theirSummary: 'THEIR-SUMMARY-WORDS: the shoot moved to Monday.',
  ownerSummary: 'OWNER-SUMMARY-WORDS: the owner planned a trip.',
  theirTask: 'THEIR-TASK-WORDS send the shoot plan',
  ownerTask: 'OWNER-TASK-WORDS order the present',
};

/** Today's brief, a scratchpad, and a summary and a task of the owner's conversation and of the contact's. */
const plant = (channel: string, senderId: string): { theirs: string } => {
  const db = mockDb.current!;
  const owner = conversation('dashboard', 'owner');
  const theirs = conversation(channel, senderId);
  db.prepare("INSERT INTO briefings (id, agent_id, content, token_count) VALUES ('b', ?, ?, 10)").run(AGENT, PLANTED.brief);
  db.prepare('UPDATE agents SET config = ? WHERE id = ?').run(JSON.stringify({ scratchpad: PLANTED.pad }), AGENT);
  const asked = (conversationId: string, title: string, summary: string, at: string): void => {
    const id = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', conversationId, content: 'please' }).id;
    createTask({ title, assignedTo: AGENT, createdBy: AGENT, origin: { kind: 'model', sourceMessageId: id, turn: 1, convKey: null } });
    createLeafSummary(AGENT, summary, 9, [id], at, at);
  };
  asked(theirs, PLANTED.theirTask, PLANTED.theirSummary, '2026-08-29 10:00:00');
  asked(owner, PLANTED.ownerTask, PLANTED.ownerSummary, '2026-08-30 10:00:00');
  return { theirs };
};

/** The planted things the turn answering `senderId` puts in front of the agent. */
const seenOn = async (channel: string, senderId: string, isOwner = false): Promise<string[]> => {
  const { theirs } = plant(channel, senderId);
  const ctx = openTurnContext(AGENT);
  ctx.address = (isOwner
    ? { kind: 'person', isOwner: true, inboundChannel: 'dashboard' }
    : { kind: 'person', isOwner: false, senderId, inboundChannel: channel, name: 'x' }) as never;
  ctx.conversationId = isOwner ? conversation('dashboard', 'owner') : theirs;
  const built = await assembleContext(AGENT, MODEL);
  const seen = JSON.stringify([built.messages, built.scratchpadLane, built.activeTasksLane, built.attemptLedgerLane]);
  return Object.entries(PLANTED).filter(([, words]) => seen.includes(words.split(':')[0].split(' ')[0])).map(([name]) => name);
};

describe("a contact's turn carries no brief and no other summaries", () => {
  it('a Project Only turn holds their summary and their task only', async () => {
    expect(await seenOn('imessage', ONLY)).toEqual(['theirSummary', 'theirTask']);
  });

  it("a Don't Over-Share turn holds both tasks as well", async () => {
    expect(await seenOn('imessage', FRIEND)).toEqual(['theirSummary', 'theirTask', 'ownerTask']);
  });

  it("a contact's phone call holds their summary even when the owner's is newer", async () => {
    const seen = await seenOn('phone', FRIEND);
    expect(seen).toContain('theirSummary');
    expect(seen).not.toContain('ownerSummary');
  });

  it("the owner's turn holds all six", async () => {
    expect(await seenOn('imessage', FRIEND, true)).toEqual(Object.keys(PLANTED));
  });
});
