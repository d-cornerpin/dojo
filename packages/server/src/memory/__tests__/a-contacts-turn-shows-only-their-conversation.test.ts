// A turn that answers a contact below Open Book is shown that contact's conversation and this turn's own rows,
// never the owner's chat or his notices. The owner's turn and an Open Book contact's turn are shown everything.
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
import { insertMessage, insertEngineEvent } from '../message-store.js';
import { createLeafSummary } from '../dag.js';
import { transition } from '../../work/store.js';
import { runTurnTrigger } from '../../agent/v2/steps/preflight/turn-trigger.js';
import { runInboundAndAbort } from '../../agent/v2/steps/preflight/inbound-and-abort.js';
import { computeTurnAddress } from '../../agent/v2/turn-address.js';
import { engineEventRoot } from '../../agent/v2/work-lineage.js';
import { resolveServedWork } from '../../agent/v2/stale-work-ids.js';
import type { PreflightContext } from '../../agent/v2/steps/preflight/index.js';
import { resolveOrCreateConversation } from '../conversations.js';
import { idsInView } from '../store.js';
import { renderRecallLane } from '../recall-lane.js';
import { inboundIMessageText } from '../../tools/inbound-fences.js';

const AGENT = 'agent-kept';
const MODEL = 'model-kept';
const ONLY = '+15550001111';
const FRIEND = '+15550003333';
const OPEN = '+15550004444';
const DINNER = 'The anniversary dinner is on Friday.';
const NOTICE = '[Engine event: audit] a notice about the flight on Friday';
const EARLIER = 'Can we move the shoot?';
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
  inboundMeta: JSON.stringify({ channel: 'imessage', sender: senderId, authorized: true }),
  content: '[SOURCE: IMESSAGE FROM x] ' + inboundIMessageText(false, 'x', words),
}).id;

/** The owner's chat, an engine notice and an earlier exchange with the contact, as they lie before the turn. */
const plant = (senderId: string): { dinner: string; theirs: string } => {
  const owner = conversation('dashboard', 'owner');
  const theirs = conversation('imessage', senderId);
  const dinner = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', conversationId: owner, content: DINNER }).id;
  insertMessage({ agentId: AGENT, role: 'assistant', conversationId: owner, content: 'Noted.' });
  insertMessage({ agentId: AGENT, role: 'user', lane: 'events', originIntent: 'completion_report', content: NOTICE });
  text(senderId, theirs, EARLIER);
  insertMessage({ agentId: AGENT, role: 'assistant', conversationId: theirs, content: 'Yes, to Monday.' });
  return { dinner, theirs };
};

/** What the turn shows as its history and events. Recall is apart: it brings back what relates, by its own rules. */
const assembled = async (): Promise<string> => {
  const built = await assembleContext(AGENT, MODEL);
  return JSON.stringify([built.messages, built.eventsLane]);
};

/** The turn that answers `senderId`, whose new text is the trigger. */
const contactTurn = async (senderId: string) => {
  const rows = plant(senderId);
  const id = text(senderId, rows.theirs, ASK);
  const ctx = openTurnContext(AGENT);
  ctx.address = { kind: 'person', isOwner: false, senderId, inboundChannel: 'imessage', name: 'x' } as never;
  ctx.root = { kind: 'ask', id, sourceMessageId: id, conversationId: rows.theirs };
  ctx.conversationId = rows.theirs;
  ctx.triggerMessageId = id;
  return { ...rows, id, seen: await assembled() };
};

const holds = (seen: string) => ({
  dinner: seen.includes(DINNER), notice: seen.includes('flight on Friday'), earlier: seen.includes(EARLIER), ask: seen.includes(ASK),
});
const THEIRS_ONLY = { dinner: false, notice: false, earlier: true, ask: true };
const EVERYTHING = { dinner: true, notice: true, earlier: true, ask: true };

/** A task asked for by `sourceMessageId`, its run due, taken through the preflight's trigger and inbound steps. */
const runOfTask = (sourceMessageId: string) => {
  const at = Date.now() - 60_000;
  const db = mockDb.current!;
  // Everything earlier has been seen and answered, so the run is what is owed.
  db.prepare('UPDATE messages SET turn_number = 1, served_by_turn = 1').run();
  for (const { id } of db.prepare("SELECT id FROM work WHERE kind = 'ask' AND state = 'open'").all() as Array<{ id: string }>) {
    transition(id, { to: 'claimed', by: 'agent', actorId: AGENT, claimedByTurn: 1, reason: 'answered' });
  }
  db.prepare(`INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id, state, intent, wakes, closes_thread, title, task_kind, source_message_id, opened_at, updated_at)
    VALUES ('task-r', 'task', ?, 'agent', ?, 'tracker', 'task-r', 'claimed', 'task', 1, 0, 'Send the plan', 'reminder', ?, ?, ?)`).run(AGENT, AGENT, sourceMessageId, at, at);
  db.prepare(`INSERT INTO work (id, kind, parent_id, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, sequence, opened_at, updated_at)
    VALUES ('run-1', 'occurrence', 'task-r', ?, 'schedule', 'schedule', 'task-r', 'open', 'occurrence', 0, 0, 'a run', 1, ?, ?)`).run(AGENT, at, at);
  insertEngineEvent({ agentId: AGENT, content: 'Time to send the plan', originIntent: 'scheduler', work: { taskId: 'task-r', runId: 'run-1', rootKind: 'occurrence', rootId: 'run-1' } });
  const ctx = openTurnContext(AGENT);
  const pre = { agentId: AGENT, setAgentStatus: () => undefined, startStatusHeartbeat: () => undefined } as unknown as PreflightContext;
  const out = runTurnTrigger(ctx, pre);
  if (out.directive !== 'proceed') throw new Error('expected proceed');
  const { inboundChannel } = runInboundAndAbort(ctx, pre, { jobRow: out.outputs.jobRow } as never);
  const owner = { kind: 'user', name: 'Owner', relation: 'owner', channel: 'dashboard', senderId: null, threadId: null, senderIsAgent: false } as const;
  // What the classification step publishes for a claimed engine event.
  const event = out.outputs.item!.event!;
  ctx.root = engineEventRoot(event);
  ctx.triggerMessageId = event.id;
  ctx.servedWork = resolveServedWork(event.taskId!, event.runId);
  ctx.address = computeTurnAddress({ counterparty: owner, isEngineTurn: true, isNotificationTurn: false, inboundChannel, inboundContext: null, autoRoutes: true });
  return ctx;
};

describe("a contact's turn shows only their conversation", () => {
  it.each([['Project Only', ONLY], ["Don't Over-Share", FRIEND]])('a run of a task a %s contact asked for is kept to their conversation', async (_level, sender) => {
    const { theirs } = plant(sender);
    const ctx = runOfTask(text(sender, theirs, ASK));
    expect(ctx.address!.deliveryChannel).toBe('imessage');
    expect(holds(await assembled())).toMatchObject({ dinner: false, notice: false, earlier: true });
  });

  it('a run of a task the owner asked for holds everything', async () => {
    plant(FRIEND);
    const owner = conversation('dashboard', 'owner');
    runOfTask(insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', senderId: 'owner', conversationId: owner, content: ASK }).id);
    expect(holds(await assembled())).toEqual(EVERYTHING);
  });

  it.each([['with', true], ['without', false]])('a request behind a summary %s a subject stays in its own turn, and no owner row with it', async (_w, subject) => {
    const theirs = conversation('imessage', FRIEND);
    const id = text(FRIEND, theirs, ASK);
    createLeafSummary(AGENT, 'Plans were asked about.', 5, [id], '2026-08-29 10:00:00', '2026-08-29 10:05:00');
    if (!subject) mockDb.current!.prepare('UPDATE summaries SET subject_key = NULL').run();
    insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', conversationId: conversation('dashboard', 'owner'), content: DINNER });
    transition(`ask:${id}`, { to: 'claimed', by: 'agent', actorId: AGENT, claimedByTurn: 1, reason: 'answered' });
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'engine', isOwner: false, senderId: null, inboundChannel: 'engine', name: '' } as never;
    ctx.root = { kind: 'ask', id, sourceMessageId: id, conversationId: theirs };
    const seen = await assembled();
    expect(seen.split(ASK).length - 1).toBe(1);
    expect(seen).not.toContain(DINNER);
  });

  it.each([['Project Only', ONLY], ["Don't Over-Share", FRIEND]])('a %s turn holds their exchange and nothing else', async (_level, sender) => {
    const turn = await contactTurn(sender);
    expect(holds(turn.seen)).toEqual(THEIRS_ONLY);
    expect(idsInView(AGENT).has(turn.id)).toBe(true);
    expect(idsInView(AGENT).has(turn.dinner)).toBe(false);
  });

  it('an engine turn serving their request is kept the same way', async () => {
    const { theirs } = plant(FRIEND);
    const id = text(FRIEND, theirs, ASK);
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'engine', isOwner: false, senderId: null, inboundChannel: 'engine', name: '' } as never;
    ctx.root = { kind: 'ask', id, sourceMessageId: id, conversationId: theirs };
    ctx.conversationId = null;
    expect(holds(await assembled())).toEqual(THEIRS_ONLY);
  });

  it('a turn whose conversation cannot be told shows only the message that started it', async () => {
    const { theirs } = plant(FRIEND);
    const id = text(FRIEND, theirs, ASK);
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: false, senderId: FRIEND, inboundChannel: 'imessage', name: 'x' } as never;
    ctx.root = { kind: 'ask', id, sourceMessageId: id, conversationId: null };
    ctx.conversationId = null;
    expect(holds(await assembled())).toEqual({ dinner: false, notice: false, earlier: false, ask: true });
  });

  it("an engine turn serving the owner's own dashboard message holds everything", async () => {
    const { theirs } = plant(FRIEND);
    text(FRIEND, theirs, ASK);
    const owner = conversation('dashboard', 'owner');
    const id = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', senderId: 'owner', conversationId: owner, content: 'Go ahead.' }).id;
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'engine', isOwner: false, senderId: null, inboundChannel: 'engine', name: '' } as never;
    ctx.root = { kind: 'ask', id, sourceMessageId: id, conversationId: owner };
    expect(holds(await assembled())).toEqual(EVERYTHING);
  });

  it("recall brings no line of the owner's chat into a contact's turn", async () => {
    const turn = await contactTurn(FRIEND);
    const recalled = renderRecallLane({
      agentId: AGENT, includeVault: false, excludeIds: new Set(), alreadyAnsweredAskIds: new Set(), conversationId: turn.theirs,
      msgHits: [{ sourceId: turn.dinner }, { sourceId: turn.id }], vaultHits: [],
    });
    expect(JSON.stringify(recalled?.messages ?? [])).not.toContain(DINNER);
    expect(JSON.stringify(recalled?.messages ?? [])).toContain(ASK);
  });

  it('an Open Book turn holds everything', async () => {
    expect(holds((await contactTurn(OPEN)).seen)).toEqual(EVERYTHING);
  });

  it("the owner's turn holds everything", async () => {
    const { theirs } = plant(FRIEND);
    text(FRIEND, theirs, ASK);
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: true, inboundChannel: 'dashboard' } as never;
    ctx.conversationId = conversation('dashboard', 'owner');
    expect(holds(await assembled())).toEqual(EVERYTHING);
  });
});
