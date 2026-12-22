// A phone call turn starts light: its view holds this call's rows, the newest summary of everything else,
// the pinned memories and one line saying what the view is. The other conversations and the older summaries
// stay stored, not in view; `history_search` and `recall_recent_thread` find them when the caller asks.
// Every other turn is assembled as before.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

vi.mock('../embeddings.js', () => ({
  generateEmbedding: async (t: string) => new Float32Array([t.length % 7, 1, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));

vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));

const windowNow = { value: 200000 };
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => windowNow.value,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

vi.mock('../vector-search.js', () => ({
  vectorSearchMany: async () => [{}],
  vectorSearch: async () => [],
}));

import { runMigrations } from '../../db/migrations.js';
import { assembleContext } from '../assembler.js';
import { createLeafSummary } from '../dag.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { turnBoundary } from '../../agent/turn-state.js';
import type { TurnAddress } from '../../agent/v2/turn-address.js';

const AGENT = 'agent-call-view';
const MODEL = 'model-call-view';
const DAY_ONE = Date.parse('2026-08-30T18:00:00Z');
const PHONE = 'conv-call-view-phone';
const CHAT = 'conv-call-view-chat';
const PINNED_WORDS = 'PINNED-WORDS: text the owner before calling.';
const CALL_OLD_WORDS = 'CALL-OLD-WORDS: the caller read out the first number.';
const CALL_NOW_WORDS = 'CALL-NOW-WORDS: what was the number you just said?';
const CHAT_WORDS = 'OTHER-CHAT-WORDS: the dashboard chat asked about the depot seal.';
const OLDER_SUMMARY = 'OLDER-SUMMARY-WORDS: the first draft of the quote was started.';
const NEWER_SUMMARY = 'NEWER-SUMMARY-WORDS: the quote went out and was accepted.';
const LATE_WORDS = 'LATE-WORDS: hello, are you still there?';

type Assembled = Awaited<ReturnType<typeof assembleContext>>;
type View = Assembled['messages'];
const textOf = (v: View): string => v.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');

let seq = 0;

function seedModel(): void {
  const db = mockDb.current!;
  db.prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')",
  ).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'ds4-local', 'DS4', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, windowNow.value);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'Call view', MODEL);
}

function row(role: string, content: string, turn: number | null, conversationId: string): string {
  seq += 1;
  const id = `call-view-${seq}`;
  const kind = role === 'assistant' ? 'agent-text' : role === 'system' ? 'working-note' : 'user-text';
  mockDb.current!.prepare(
    `INSERT INTO messages (id, agent_id, role, lane, sender_id, content, display_kind, display_tier,
                           turn_number, conversation_id, provenance, authorized, token_count, created_at)
     VALUES (?, ?, ?, 'owner', 'owner', ?, ?, 'user-visible', ?, ?, 'live', 1, ?, ?)`,
  ).run(id, AGENT, role, content, kind, turn, conversationId, Math.max(1, Math.ceil(content.length / 4)),
    DAY_ONE - 3_600_000 + seq * 1000);
  return id;
}

/** A pinned memory of this agent's, as the board view reads it. */
function seedVault(): void {
  mockDb.current!.prepare(
    `INSERT INTO vault_entries (id, agent_id, type, content, confidence, is_permanent, is_pinned, is_obsolete, created_at, updated_at)
     VALUES ('pin-call-view', ?, 'note', ?, 1.0, 1, 1, 0, datetime('now'), datetime('now'))`,
  ).run(AGENT, PINNED_WORDS);
}

/** Two top-level summaries of the dashboard chat, the older one written a day before the newer. */
function seedSummaries(linkId: string): void {
  createLeafSummary(AGENT, OLDER_SUMMARY, 9, [linkId], '2026-08-29 10:00:00', '2026-08-29 10:05:00');
  createLeafSummary(AGENT, NEWER_SUMMARY, 9, [linkId], '2026-08-30 09:00:00', '2026-08-30 09:05:00');
}

/** A call in progress beside a dashboard chat, a pinned memory and two summaries. The trigger row's id. */
function seedWorld(): string {
  row('user', CALL_OLD_WORDS, 5, PHONE);
  const trigger = row('user', CALL_NOW_WORDS, 7, PHONE);
  const chatRow = row('user', CHAT_WORDS, 2, CHAT);
  seedVault();
  seedSummaries(chatRow);
  return trigger;
}

/** A person address on the channel this turn came in on. */
function addressOn(channel: 'phone' | 'dashboard'): TurnAddress {
  const phone = channel === 'phone';
  return {
    kind: 'person', name: 'the caller', relation: 'owner', isOwner: true,
    senderId: null, threadId: null,
    inboundChannel: channel,
    boundChannel: phone ? 'phone' : null,
    inboundContext: null,
    deliveryChannel: phone ? 'phone' : 'dashboard',
    routed: phone, autoRoutes: phone, heldWake: false,
  };
}

function openTurn(channel: 'phone' | 'dashboard', conversationId: string, turnNumber: number, triggerMessageId: string | null): void {
  const ctx = openTurnContext(AGENT);
  ctx.address = addressOn(channel);
  ctx.conversationId = conversationId;
  ctx.turnNumber = turnNumber;
  ctx.triggerMessageId = triggerMessageId;
}

beforeEach(() => {
  seq = 0;
  vi.useFakeTimers();
  vi.setSystemTime(DAY_ONE);
  windowNow.value = 200000;
  mockDb.current = new Database(':memory:');
  runMigrations();
  seedModel();
});

afterEach(() => {
  endTurnContext(AGENT);
  turnBoundary.delete(AGENT);
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a call turn sees the call, the newest summary and the pinned memories', () => {
  it('the call turn holds the call, the newest summary and the pinned memory, and none of the rest', async () => {
    const trigger = seedWorld();
    openTurn('phone', PHONE, 7, trigger);
    const seen = textOf((await assembleContext(AGENT, MODEL)).messages);
    expect(seen, 'the older row of this call').toContain('CALL-OLD-WORDS');
    expect(seen, 'the caller question of the present turn').toContain('CALL-NOW-WORDS');
    expect(seen, 'the pinned memory').toContain(PINNED_WORDS);
    expect(seen, 'the newest summary').toContain('NEWER-SUMMARY-WORDS');
    expect(seen, 'the line that says what the view is').toContain('This is a phone call');
    expect(seen, 'the other conversation stays out').not.toContain('OTHER-CHAT-WORDS');
    expect(seen, 'the older summary stays out').not.toContain('OLDER-SUMMARY-WORDS');
  });

  it('words said while the turn is still working wait for their own turn', async () => {
    const trigger = seedWorld();
    openTurn('phone', PHONE, 7, trigger);
    const pickedUp = (mockDb.current!.prepare('SELECT MAX(seq) AS s FROM messages').get() as { s: number }).s;
    turnBoundary.set(AGENT, pickedUp);
    row('user', LATE_WORDS, null, PHONE);
    const seen = textOf((await assembleContext(AGENT, MODEL)).messages);
    expect(seen, 'the late words wait for their own turn').not.toContain('LATE-WORDS');
    expect(seen, 'the caller question of the present turn').toContain('CALL-NOW-WORDS');
  });

  it('the same rows on a dashboard turn hold the other conversation as before', async () => {
    const trigger = seedWorld();
    openTurn('phone', PHONE, 7, trigger);
    endTurnContext(AGENT);
    openTurn('dashboard', CHAT, 2, null);
    const seen = textOf((await assembleContext(AGENT, MODEL)).messages);
    expect(seen, 'the conversation view is untouched').toContain(CHAT_WORDS);
    expect(seen, 'no call line on a dashboard turn').not.toContain('This is a phone call');
  });
});
