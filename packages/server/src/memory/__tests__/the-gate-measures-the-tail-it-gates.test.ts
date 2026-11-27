// The compaction gate's dry run must measure the whole span the assembler will send, not a row-cap slice.
// A heavy tail past the cap then reaches the trigger and folds; a small or covered tail never over-asks.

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
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));

vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));

// A fixed fictional summary, so a compaction that runs produces the same text every time.
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({
    content: 'Earlier in this run the two sides worked through the depot crate inventory.',
    toolCalls: [],
    usage: {},
  }),
  // A hoisted vi.mock factory can't read const WINDOW, so this file repeats the window as a literal.
  getContextWindow: () => 32_000,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

import {
  checkAndCompact, estimateAssembledTokens,
} from '../compaction.js';
// Without the reset, one clause's compaction brakes the next clause's gate for fifteen minutes.
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { __resetEstimateCacheForTests } from '../assembled-estimate-cache.js';
import { contextWindowPolicy, CONTEXT_THRESHOLD, getFreshTailCount } from '../budget.js';
import { freshTailHorizon, rowsLeavingView } from '../tail-horizon.js';
import { assembleContext } from '../assembler.js';
import { assembleWithNothingOutOfViewUnsummarised } from '../out-of-view.js';
import { insertMessage } from '../message-store.js';
import { createLeafSummary } from '../dag.js';
import { runMigrations } from '../../db/migrations.js';

const AGENT = 'agent-t100';
const MODEL = 'model-t100';
/** `getFreshTailCount(32000) = 40` rows, and the token trigger sits at 0.96 × 32,000. */
const WINDOW = 32_000;
// The gate's token trigger: the same expression runCheckAndCompact builds.
const TOKEN_TRIGGER = CONTEXT_THRESHOLD * WINDOW;

const db = (): Database.Database => mockDb.current!;

function seedModel(): void {
  db().prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:11434/v1')",
  ).run();
  db().prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'local-mix', 'Local Mix', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, WINDOW);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'Instrument', MODEL);
}

// message-store stamps token_count = ceil(chars / 4), so a body padded to tokens * 4 costs exactly tokens.
function bodyOfTokens(tokens: number, tag: string): string {
  const head = `[${tag}] `;
  const filler = 'the depot crate inventory was checked against the clipboard again. ';
  let text = head;
  while (text.length < tokens * 4) text += filler;
  return text.slice(0, tokens * 4);
}

let turnNo = 0;

// One outer turn: the ask and the answer, both at rowTokens apiece.
function appendTurn(rowTokens: number): void {
  turnNo++;
  db().prepare(
    `INSERT OR IGNORE INTO turns (agent_id, turn_number, kind, started_at, ended_at, exit_reason, answered)
     VALUES (?, ?, 'user', datetime('now'), NULL, NULL, 0)`,
  ).run(AGENT, turnNo);
  insertMessage({
    agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner',
    content: bodyOfTokens(rowTokens, `t${turnNo}u`), turnNumber: turnNo,
  });
  insertMessage({
    agentId: AGENT, role: 'assistant', lane: 'owner',
    content: bodyOfTokens(rowTokens, `t${turnNo}a`), turnNumber: turnNo,
  });
}

// The row cap's own view: the newest cap rows, summed by stored token count.
function rowCapViewTokens(cap: number): number {
  const rows = db().prepare(
    'SELECT token_count AS t FROM (SELECT token_count FROM messages WHERE agent_id = ? ORDER BY seq DESC LIMIT ?)',
  ).all(AGENT, cap) as Array<{ t: number }>;
  return rows.reduce((sum, r) => sum + r.t, 0);
}

beforeEach(() => {
  turnNo = 0;
  __resetBrakesForTests();
  __resetEstimateCacheForTests();
  mockDb.current = new Database(':memory:');
  runMigrations();
  seedModel();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

// A tail heavier than the row cap must reach the token trigger, with no row trigger to lean on.
describe('t100 §1 — a heavy tail past the row cap reaches the token trigger', () => {
  function seedHeavyRunPastTheCap(cap: number): void {
    for (let t = 1; t <= 34; t++) appendTurn(600);
    expect(rowCapViewTokens(cap)).toBeLessThan(TOKEN_TRIGGER);          // 24,000 < 30,720
    // The row trigger stays shut, so only the token trigger can act.
    expect(rowsLeavingView({})).toBeNull();
  }

  it('the gate measures the whole span, and that reading is over the trigger', async () => {
    const cap = getFreshTailCount(WINDOW);
    const policy = contextWindowPolicy(WINDOW, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
    expect(cap).toBe(40);
    seedHeavyRunPastTheCap(cap);

    const horizon = freshTailHorizon(AGENT, policy);
    expect(horizon.rowsSinceBoundary).toBe(68);
    expect(horizon.requestRows).toBe(68);
    expect(horizon.rowsSinceBoundary).toBeGreaterThan(cap);

    // The gate's dry run measures the span the assembler will ask for.
    const est = await estimateAssembledTokens(AGENT, WINDOW, MODEL);
    // The read stops once the newest rows cover twice the budget; the rest are set aside for folding.
    expect(est.view.tailTokens).toBeGreaterThan(40 * 600);
    expect(est.view.tailTokens).toBeLessThanOrEqual(68 * 600);
    expect(est.view.tailTokens).toBeGreaterThan(est.view.tailRoomTokens);
    // The trim keeps no more than the room allows.
    expect(est.freshTailTokens).toBeLessThanOrEqual(est.view.tailRoomTokens);
  }, 120_000);

  // The same fixture proves the decision itself: compaction runs, not just the count.
  it('and the decision it feeds: a compaction actually runs on that turn', async () => {
    const cap = getFreshTailCount(WINDOW);
    seedHeavyRunPastTheCap(cap);

    // The assembly door folds rows the trim cut, on the turn itself, before the call.
    await assembleWithNothingOutOfViewUnsummarised(AGENT, WINDOW, () => assembleContext(AGENT, MODEL));
    const folded = (db().prepare('SELECT COUNT(*) AS n FROM summary_messages sm JOIN messages m ON m.id = sm.message_id WHERE m.agent_id = ?').get(AGENT) as { n: number }).n;
    expect(folded).toBeGreaterThan(0);
  }, 120_000);
});

// Control: below the row cap the gate asks for the cap and fires no trigger, so it never compacts early.
describe('t100 §2 — a young conversation is the pre-seam answer exactly', () => {
  it('the gate asks for the row cap, measures what is there, and no trigger fires', async () => {
    const cap = getFreshTailCount(WINDOW);
    const policy = contextWindowPolicy(WINDOW, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
    for (let t = 1; t <= 15; t++) appendTurn(600);                       // 30 rows, under the cap

    const horizon = freshTailHorizon(AGENT, policy);
    expect(horizon.keepFromSeq).toBe(0);                                 // no front filter
    expect(horizon.requestRows).toBe(cap);                               // the floor's own ask
    expect(horizon.rowsSinceBoundary).toBe(30);

    const est = await estimateAssembledTokens(AGENT, WINDOW, MODEL);
    expect(est.view.tailTokens).toBe(30 * 600);                         // every row there is
    expect(est.total).toBeLessThan(TOKEN_TRIGGER);                       // 18,000 < 30,720
    expect(rowsLeavingView({})).toBeNull();

    const result = await checkAndCompact(AGENT, MODEL, WINDOW, {});
    expect(result.leafCreated).toBe(0);
  }, 120_000);

  // Deep compaction: the ask is anchored at the boundary, so the gate counts only uncovered rows.
  it('the deep-compaction state asks for the SPAN, and the gate counts the span', async () => {
    const cap = getFreshTailCount(WINDOW);
    const policy = contextWindowPolicy(WINDOW, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
    for (let t = 1; t <= 60; t++) appendTurn(150);                       // 120 light rows
    const covered = db().prepare(
      'SELECT id FROM messages WHERE agent_id = ? ORDER BY seq ASC LIMIT 110',
    ).all(AGENT) as Array<{ id: string }>;
    expect(covered.length).toBe(110);
    createLeafSummary(AGENT, 'The depot inventory run, condensed.', 400,
      covered.map((r) => r.id), '2026-01-01 00:00:00', '2026-01-02 00:00:00');

    const horizon = freshTailHorizon(AGENT, policy);
    expect(horizon.rowsSinceBoundary).toBe(10);
    expect(horizon.rowsSinceBoundary, 'the state: a span SHORTER than the cap').toBeLessThan(cap);
    expect(horizon.keepFromSeq, 'the front is the boundary, a fixed address')
      .toBe(horizon.anchorSeq + 1);
    expect(horizon.requestRows, 'and the ask is the span, not the cap').toBe(10);

    // The count is the uncovered span, not a cap-sized slice of all 120 rows.
    const est = await estimateAssembledTokens(AGENT, WINDOW, MODEL);
    expect(est.freshTailCount).toBe(10);
    expect(est.view.tailTokens).toBe(10 * 150);
  }, 120_000);
});
