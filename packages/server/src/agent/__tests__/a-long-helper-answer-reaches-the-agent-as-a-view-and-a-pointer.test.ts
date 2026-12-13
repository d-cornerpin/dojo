// A LONG HELPER ANSWER REACHES THE AGENT AS A VIEW AND A POINTER, NOT AS A DOJO RELAY.
// An answer over the room used to be too big to put back, so the Dojo relayed it to the person itself. Now the
// order shows each piece as its stored row's head, tail and `msg:` pointer, sized to the piece's share of the
// window, and the agent reads the whole with `tool_result_read`; the Dojo sends the person nothing. Driven
// through the real transport door, the real turn finalize and the real settlement; only the model loop is a script.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { deliverA2AMessage, joinOrderFor } from '../a2a-transport.js';
import { openTurnContext, endTurnContext } from '../turn-context.js';
import { startTurn, finalizeTurn } from '../v2/turn-record.js';
import { claimAsk, stampClaimingTurn, openDelegationJoin } from '../../work/store.js';
import { recordDelivery } from '../v2/deliveries.js';
import { settleAsksAtTurnFinalize } from '../../work/ask-settlement.js';
import { getAgentRuntime } from '../runtime.js';
import * as shared from '../shared-state.js';
import { pickedUp } from '../v2/__tests__/helpers/live-turn.js';
import { findToolResult } from '../../memory/kept-results.js';
import { TOOL_RESULT_VIEW_CHARS, POINTER_LABEL_ROOM_CHARS, resultLines } from '../../memory/tool-result-view.js';
import { CHARS_PER_TOKEN } from '../../memory/budget.js';

vi.setConfig({ testTimeout: 30_000 });

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: vi.fn(async () => new Float32Array(8)),
  queueEmbedding: vi.fn(),
}));
// Every agent runs on the small-window model below, so one answer over it is what the order must size.
vi.mock('../model.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../model.js')>()),
  getContextWindow: () => 32_000,
}));
const turnScript: Array<() => Promise<void>> = [];
let lastRunTouch = Date.now();
vi.mock('../v2/loop.js', () => ({
  runV2Turn: async () => {
    lastRunTouch = Date.now();
    try { const step = turnScript.shift(); if (step) await step(); } finally { lastRunTouch = Date.now(); }
  },
}));
vi.mock('../../services/imessage-bridge.js', () => ({
  sendAlert: vi.fn(), maybeForwardToImessage: vi.fn(),
}));

const AGENT = 'desk-owner';
const HELPERS = ['desk-helper-1', 'desk-helper-2', 'desk-helper-3'];
const HELPER_NAMES = ['Helper', 'Helper Two', 'Helper Three'];
// The transport knows a thread by the eight after `thread-`, so each id varies there.
const THREADS = ['thread-h1aaa-0001', 'thread-h2aaa-0002', 'thread-h3aaa-0003'];
const CONV = 'conv-1';
const ASK_A_MSG = 'm-ask-a';
const ASK_A = `ask:${ASK_A_MSG}`;
const WINDOW_TOKENS = 32_000;

/** A piece's share of the room the order may show: 40% of the agent's window in characters, over the pieces. */
const roomFor = (pieces: number): number =>
  Math.min(TOOL_RESULT_VIEW_CHARS, Math.floor(0.4 * WINDOW_TOKENS * CHARS_PER_TOKEN / pieces));

const db = (): Database.Database => mockDb.current!;

beforeEach(async () => {
  // ONE module instance for the file (no `resetModules`): a queued-wakeup timer left over from an
  // earlier test then fires into that same instance, which `afterEach` waits out below.
  turnScript.length = 0;
  shared.activeRuns.clear();
  shared.pendingWakeups.clear();
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
});
afterEach(async () => {
  lastRunTouch = Date.now();
  while (Date.now() - lastRunTouch < 900 || shared.activeRuns.size > 0) await new Promise((r) => setTimeout(r, 100));
  mockDb.current?.close();
  mockDb.current = null;
});

async function boot(): Promise<void> {
  runMigrations();
  db().prepare(
    `INSERT INTO providers (id, name, type, auth_type) VALUES ('test-prov', 'Test Provider', 'anthropic', 'api_key')`,
  ).run();
  db().prepare(
    `INSERT INTO models (id, provider_id, name, api_model_id, context_window, is_enabled)
     VALUES ('small-window', 'test-prov', 'Small Window', 'test-small-model', 32000, 1)`,
  ).run();
  db().prepare(
    `INSERT INTO agents (id, name, status, session_started_at, model_id)
     VALUES (?, 'Desk', 'idle', '1970-01-01', 'small-window')`,
  ).run(AGENT);
  HELPERS.forEach((h, i) => db().prepare(
    `INSERT INTO agents (id, name, status, session_started_at, model_id) VALUES (?, ?, 'idle', '1970-01-01', 'small-window')`,
  ).run(h, HELPER_NAMES[i]));
  db().prepare(
    `INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at)
     VALUES (?, ?, 'dashboard', NULL, 'owner', datetime('now'))`,
  ).run(CONV, AGENT);
}

/** An owner message through the real writer — which also opens the ask row, as in production. */
async function ownerSays(msgId: string, text: string): Promise<void> {
  insertMessage({
    id: msgId, agentId: AGENT, role: 'user', content: text, channel: 'dashboard', senderId: 'owner',
    conversationId: CONV, inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  });
}

/** THE DELEGATING TURN: it delegates and its own line goes out; the answers come later, after it has ended. */
function scriptDelegatingTurn(helpers: number[]): () => Promise<void> {
  return async () => {
    const ctx = openTurnContext(AGENT);
    const turn = startTurn({
      agentId: AGENT, kind: 'user', subjectKind: 'conv', subjectId: CONV, rootKind: 'ask',
      rootId: ASK_A_MSG, sourceMessageId: ASK_A_MSG, convKey: CONV,
    });
    ctx.turnNumber = turn;
    claimAsk(ASK_A, AGENT);
    stampClaimingTurn(ASK_A, turn);
    pickedUp(AGENT, turn);
    try {
      openDelegationJoin({
        parentWorkId: ASK_A, agentId: AGENT, replyConversationId: CONV, ttlAt: Date.now() + 60 * 60_000,
        threads: helpers.map((i) => ({
          threadId: THREADS[i], assigneeAgent: HELPERS[i], intent: 'QUESTION', hopCount: 0,
        })),
      });
      insertMessage({
        id: 'm-reply-1', agentId: AGENT, role: 'assistant', content: 'I have asked the helpers; nothing back from them yet.',
        conversationId: CONV, turnNumber: turn, displayKind: 'agent-text',
      });
      recordDelivery({ agentId: AGENT, tool: 'dashboard', channel: 'dashboard', conversationId: CONV, messageId: 'm-reply-1', outcome: 'delivered' });
      finalizeTurn(AGENT, turn, 'answered', true, 'm-reply-1');
      settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: turn });
    } finally {
      endTurnContext(AGENT);
    }
  };
}

/** The helper's ANSWER, through the REAL transport door, after the delegating turn has ended. */
async function helperAnswers(at: number, payload: string): Promise<void> {
  const r = await deliverA2AMessage({
    intent: 'ANSWER' as never, threadId: THREADS[at], requiresResponse: false,
    payload, toAgent: AGENT, fromAgent: HELPERS[at],
  } as never);
  expect(r.delivered).toBe(true);
}

/** Over 100,000 characters of numbered lines, first and last findable. */
function longAnswer(tag: string): string {
  const lines: string[] = [];
  for (let i = 1; i <= 2400; i++) lines.push(`${i} of 2400 [${tag}]: ${'finding detail '.repeat(4).trimEnd()}`);
  const text = lines.join('\n');
  expect(text.length).toBeGreaterThan(100_000);
  return text;
}

/** The stored inbound row of one helper's ANSWER, in the main agent's store. */
const a2aRow = (at: number): { id: string; content: string } =>
  db().prepare(
    `SELECT id, content FROM messages WHERE agent_id = ? AND source_agent_id = ? AND a2a_intent = 'ANSWER'
     ORDER BY rowid DESC LIMIT 1`,
  ).get(AGENT, HELPERS[at]) as { id: string; content: string };

/** The piece bodies of the order, in order: what follows each `Piece N (...): ` marker. */
function pieceTexts(text: string): string[] {
  const at = [...text.matchAll(/^Piece \d+ \(from /gm)].map((m) => m.index ?? 0);
  return at.map((start, i) => {
    const piece = text.slice(start, i + 1 < at.length ? at[i + 1] - 1 : text.length);
    return piece.slice(piece.indexOf('): ') + 4);
  });
}

const askRow = (): { state: string; due: number | null } =>
  db().prepare('SELECT state, next_attempt_at AS due FROM work WHERE id = ?').get(ASK_A) as { state: string; due: number | null };
const relayDeliveries = (): number =>
  (db().prepare(`SELECT COUNT(*) AS n FROM deliveries WHERE tool IN ('a2a-join-relay', 'a2a-join-late')`)
    .get() as { n: number }).n;

async function delegate(...helpers: number[]): Promise<void> {
  await boot();
  await ownerSays(ASK_A_MSG, 'Ask the helpers for their findings and bring them back to me');
  turnScript.push(scriptDelegatingTurn(helpers));
  await getAgentRuntime().handleMessage(AGENT, '');
}

describe('a long helper answer reaches the agent as a view and a pointer', () => {
  it('one long answer is put back as the stored row view with its pointer, and the Dojo relays nothing', async () => {
    await delegate(0);
    await helperAnswers(0, longAnswer('answer one'));
    const row = a2aRow(0);
    const order = joinOrderFor(ASK_A);
    expect(order, 'the Dojo relayed the answer instead of putting the order back').not.toBeNull();
    expect(order!.text).toContain('KEPT WHOLE, NOT ALL SHOWN');
    expect(order!.text).toContain(`tool_result_read({"id":"msg:${row.id}"`);
    const lines = resultLines(row.content);
    expect(order!.text).toContain(lines[0]);
    expect(order!.text).toContain(lines[lines.length - 1]);
    const pieces = pieceTexts(order!.text);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].length).toBeLessThanOrEqual(roomFor(1) + POINTER_LABEL_ROOM_CHARS);
    const ask = askRow();
    expect(ask.state).toBe('open');
    expect(ask.due).not.toBeNull();
    expect(relayDeliveries()).toBe(0);
    expect(findToolResult(AGENT, `msg:${row.id}`)?.content).toBe(row.content);
  });

  it('a short answer is still quoted whole in the order, with no pointer to read', async () => {
    await delegate(0);
    const ANSWER = 'No record of that identifier; I cannot give three facts about it.';
    await helperAnswers(0, ANSWER);
    const order = joinOrderFor(ASK_A);
    expect(order).not.toBeNull();
    expect(order!.text).toMatch(/Piece 1 \(from Helper, thread thread-h\): "\[EXTERNAL agent report [0-9a-f]{8} from Helper: /);
    expect(findToolResult(AGENT, `msg:${a2aRow(0).id}`)).toBeNull();
  });

  it('three long answers each keep their own pointer in the order, and the Dojo relays nothing', async () => {
    await delegate(0, 1, 2);
    for (const i of [0, 1, 2]) await helperAnswers(i, longAnswer(`answer ${['one', 'two', 'three'][i]}`));
    const rows = [0, 1, 2].map(a2aRow);
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
    const order = joinOrderFor(ASK_A);
    expect(order, 'the Dojo relayed the answers instead of putting the order back').not.toBeNull();
    for (const r of rows) {
      expect(order!.text).toContain(`tool_result_read({"id":"msg:${r.id}"`);
      expect(findToolResult(AGENT, `msg:${r.id}`)?.content).toBe(r.content);
    }
    const pieces = pieceTexts(order!.text);
    expect(pieces).toHaveLength(3);
    for (const p of pieces) expect(p.length).toBeLessThanOrEqual(roomFor(3) + POINTER_LABEL_ROOM_CHARS);
    expect(relayDeliveries()).toBe(0);
  });
});
