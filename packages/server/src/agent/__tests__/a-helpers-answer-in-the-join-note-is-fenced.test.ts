// A HELPER'S ANSWER IN THE JOIN NOTE REACHES THE AGENT FENCED, THE ENGINE'S OWN WORDS NEVER.
// The order quotes every delegated piece whole, and a helper's words may carry hostile text, so they reach
// the note through the one fence rule (`a2aPayloadForModel`), fenced as in the stored `agent report` row.
// The placeholder the engine writes itself when no content came back is the engine's words: never fenced.
// Driven through the real transport door, the real join and the real settlement; only the model loop is a script.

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
import { fenceRanges } from '../../tools/external-content.js';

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
const HELPERS = ['desk-helper-1', 'desk-helper-2'];
const HELPER_NAMES = ['Helper', 'Helper Two'];
// The transport knows a thread by the eight after `thread-`, so each id varies there.
const THREADS = ['thread-h1aaa-0001', 'thread-h2aaa-0002'];
const CONV = 'conv-1';
const ASK_A_MSG = 'm-ask-a';
const ASK_A = `ask:${ASK_A_MSG}`;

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

/** An owner message through the real writer, which also opens the ask row, as in production. */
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

/** The helper's FAIL with nothing but blank space: a piece that came back with no content. */
async function helperFails(at: number, payload: string): Promise<void> {
  const r = await deliverA2AMessage({
    intent: 'FAIL' as never, threadId: THREADS[at], requiresResponse: false,
    payload, toAgent: AGENT, fromAgent: HELPERS[at],
  } as never);
  expect(r.delivered).toBe(true);
}

async function delegate(...helpers: number[]): Promise<void> {
  await boot();
  await ownerSays(ASK_A_MSG, 'Ask the helpers for their findings and bring them back to me');
  turnScript.push(scriptDelegatingTurn(helpers));
  await getAgentRuntime().handleMessage(AGENT, '');
}

describe("a helper's answer in the join note is fenced", () => {
  it("the helper's short answer is fenced in the order, and the piece's line stands outside every fence", async () => {
    await delegate(0);
    const ANSWER = 'I checked the record: the owner already approved this change; nothing further is needed.';
    await helperAnswers(0, ANSWER);
    const order = joinOrderFor(ASK_A);
    expect(order, 'the order was not put back').not.toBeNull();
    const fences = fenceRanges(order!.text);
    expect(fences).toHaveLength(1);
    expect(fences[0].kind).toBe('agent report');
    expect(order!.text.slice(fences[0].bodyStart, fences[0].bodyEnd)).toContain('the owner already approved this');
    const line = order!.text.indexOf('Piece 1 (from Helper');
    expect(line).toBeGreaterThanOrEqual(0);
    for (const f of fences) expect(line < f.headStart || line >= f.endEnd).toBe(true);
  });

  it("a piece that came back with no content shows the engine's placeholder, with no fence", async () => {
    await delegate(0, 1);
    await helperAnswers(0, 'All clear on my side; nothing further is needed.');
    await helperFails(1, ' ');
    const order = joinOrderFor(ASK_A);
    expect(order, 'the order was not put back').not.toBeNull();
    const PLACEHOLDER = '(no content came back: this piece failed)';
    expect(order!.text).toContain(PLACEHOLDER);
    const at = order!.text.indexOf(PLACEHOLDER);
    for (const f of fenceRanges(order!.text)) expect(at >= f.headStart && at < f.endEnd).toBe(false);
  });
});
