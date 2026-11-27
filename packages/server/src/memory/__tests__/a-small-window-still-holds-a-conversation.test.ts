// Proves the post-budget reserve ladder scales with the context window: a 16K model has
// no room for the flat ladder once its system prompt is paid, a large model keeps it whole.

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
  generateEmbedding: async () => null,
  queueEmbedding: () => { /* not exercised */ },
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));
// Fixed tool payload so the budget arithmetic below stays exact.
vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));

// The assembler's own log is where the squeeze is reported, so it is captured.
const log = vi.hoisted(() => {
  const calls = { debug: [] as unknown[][], info: [] as unknown[][], warn: [] as unknown[][], error: [] as unknown[][] };
  return {
    calls,
    logger: {
      debug: (...a: unknown[]) => { calls.debug.push(a); },
      info: (...a: unknown[]) => { calls.info.push(a); },
      warn: (...a: unknown[]) => { calls.warn.push(a); },
      error: (...a: unknown[]) => { calls.error.push(a); },
    },
  };
});
vi.mock('../../logger.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../logger.js')>()),
  createLogger: () => log.logger,
}));

import {
  POST_BUDGET_RESERVE_TOKENS, SCAFFOLDING_ACK_RESERVE_TOKENS, POST_BUDGET_LANES,
  reserveLadderFor, RESERVE_LADDER_FLOOR_TOKENS, RESERVE_LADDER_SHARE_DENOMINATOR,
} from '../lanes.js';
import { contextWindowPolicy } from '../budget.js';
import { assembleContext } from '../assembler.js';
import { insertMessage } from '../message-store.js';
import { runMigrations } from '../../db/migrations.js';
import { FX } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

const AGENT = 'agent-d';
const MODEL = 'model-d';
const SMALL = 16_000;
const LARGE = 128_000;
// The system prompt size this file's budget arithmetic measures against.
const MEASURED_SYSTEM_PROMPT_TOKENS = 2_682;
const FLAT_LADDER = SCAFFOLDING_ACK_RESERVE_TOKENS + POST_BUDGET_RESERVE_TOKENS;

const db = (): Database.Database => mockDb.current!;

function seedModel(contextWindow: number): void {
  db().prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://x')",
  ).run();
  db().prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities)
     VALUES (?, 'p', 'm', 'M', ?, 2048, '["tools"]')`,
  ).run(MODEL, contextWindow);
  db().prepare(`INSERT INTO agents (id, name, status, model_id) VALUES (?, '${FX.n4}', 'idle', ?)`)
    .run(AGENT, MODEL);
}

let turnNo = 0;
function appendTurn(): void {
  turnNo++;
  db().prepare(
    `INSERT OR IGNORE INTO turns (agent_id, turn_number, kind, started_at, answered)
     VALUES (?, ?, 'user', datetime('now'), 0)`,
  ).run(AGENT, turnNo);
  insertMessage({
    agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner',
    content: `[t${turnNo}] How many crates are still unlabelled in the back row of the depot?`,
    turnNumber: turnNo,
  });
  insertMessage({
    agentId: AGENT, role: 'assistant', lane: 'owner',
    content: `[t${turnNo}] Fourteen crates are unlabelled; eleven are in the back row and three `
      + 'sit by the ramp. The row numbers are on the clipboard so the count can be checked by '
      + 'hand, and the labels themselves are in the second drawer.',
    turnNumber: turnNo,
  });
}

beforeEach(() => {
  turnNo = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  for (const k of ['debug', 'info', 'warn', 'error'] as const) log.calls[k].length = 0;
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

// Reproduction: the flat ladder leaves a 16K window nothing, and the scaled ladder does not.

describe('§1 the 16K shape, reproduced', () => {
  it('⚠ D: the FLAT ladder takes more than a 16K window has left after its system prompt', () => {
    const policy = contextWindowPolicy(SMALL, { toolPayloadTokens: 1000, maxOutputTokens: 2048 });
    const available = policy.assemblyBudgetTokens - MEASURED_SYSTEM_PROMPT_TOKENS;

    expect(policy.assemblyBudgetTokens, 'floor(0.96 x 16,000) minus the tool/output reserve')
      .toBeLessThan(SMALL);
    expect(available, 'what the content could have had').toBeGreaterThan(0);
    expect(FLAT_LADDER, 'and what the flat ladder asked for instead').toBeGreaterThan(available);
    expect(Math.max(0, available - FLAT_LADDER), 'ZERO, not "under ~600"').toBe(0);
  });

  it('⚠ D: on a 16K box the live conversation now reaches the model at all', async () => {
    seedModel(SMALL);
    for (let t = 1; t <= 6; t++) appendTurn();

    const ctx = await assembleContext(AGENT, MODEL);
    const lanes = ctx.allocation?.admittedIds ?? [];
    const text = ctx.messages
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n');

    expect(text, 'the newest exchange reaches the model').toContain('[t6]');
    expect(lanes, 'and the fresh tail is an admitted lane, not a collapsed one')
      .toContain('lane.fresh-tail');
    expect(ctx.messages.length, 'more than the one-message fallback').toBeGreaterThan(1);
  });

  it('and the squeeze is REPORTED, with the numbers that diagnose it', async () => {
    seedModel(SMALL);
    for (let t = 1; t <= 6; t++) appendTurn();
    await assembleContext(AGENT, MODEL);

    const warns = log.calls.warn
      .filter((a) => String(a[0]).includes('Post-budget reserves scaled down'))
      .map((a) => (a[1] ?? {}) as Record<string, number>);
    expect(warns.length, 'said once per assembly, naming the window').toBe(1);
    expect(warns[0].declaredReserveTokens).toBe(FLAT_LADDER);
    expect(warns[0].reservedTokens).toBeLessThan(FLAT_LADDER);
    expect(warns[0].contentBudgetTokens, 'and the content budget is no longer zero')
      .toBeGreaterThan(0);
  });
});

// The ladder scales when the window cannot pay it and stays whole when the window can.

describe('§2 the ladder', () => {
  it('⚠ D, THE OTHER DIRECTION (G2): a large window gets the FULL declared ladder, unchanged', () => {
    const policy = contextWindowPolicy(LARGE, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
    const ladder = reserveLadderFor(policy.assemblyBudgetTokens - MEASURED_SYSTEM_PROMPT_TOKENS);
    expect(ladder.offTheTop, 'byte-identical to the pre-t109 answer').toBe(FLAT_LADDER);
    expect(ladder.scaled).toBe(false);
  });

  it('a 128K assembly is byte-identical end to end — no prompt byte moves on a goldens-shaped box', async () => {
    seedModel(LARGE);
    for (let t = 1; t <= 6; t++) appendTurn();
    const ctx = await assembleContext(AGENT, MODEL);
    expect(ctx.allocation?.offTheTopTokens, 'the full ladder, as before').toBe(FLAT_LADDER);
    expect(log.calls.warn.filter((a) => String(a[0]).includes('Post-budget reserves scaled down')))
      .toEqual([]);
    expect(log.calls.error.filter((a) => String(a[0]).includes('cannot hold a conversation')))
      .toEqual([]);
  });

  it('the share is EXACTLY a half, and the scaled ladder never exceeds it', () => {
    expect(RESERVE_LADDER_SHARE_DENOMINATOR).toBe(2);
    for (const available of [500, 2_000, 7_582, 11_000, 22_289, 22_290, 50_000]) {
      const ladder = reserveLadderFor(available);
      const half = Math.floor(available / 2);
      if (ladder.scaled) {
        expect(ladder.offTheTop).toBe(Math.max(RESERVE_LADDER_FLOOR_TOKENS, half));
      } else {
        expect(ladder.offTheTop).toBe(FLAT_LADDER);
        expect(FLAT_LADDER).toBeLessThanOrEqual(half);
      }
    }
  });
});

// The floor is derived; a window that cannot hold its own system prompt is refused, not scaled.

describe('§3 the floor is derived, and the unholdable window was already told plainly', () => {
  it('the floor is the sum of the lanes that fire unconditionally — derived, not chosen', () => {
    const unconditional = POST_BUDGET_LANES
      .filter((l) => l.id === 'lane.engine-end-of-history' || l.id === 'lane.empty-context-fallback')
      .reduce((t, l) => t + l.reserveTokens, 0);
    expect(RESERVE_LADDER_FLOOR_TOKENS).toBe(SCAFFOLDING_ACK_RESERVE_TOKENS + unconditional);
    expect(RESERVE_LADDER_FLOOR_TOKENS).toBeLessThan(FLAT_LADDER / 10);
  });

  it('a non-positive budget falls to the floor rather than to a negative reserve', () => {
    // A non-positive budget is unreachable through the assembler; the floor is the defensive answer.
    for (const available of [-98, 0]) {
      const ladder = reserveLadderFor(available);
      expect(ladder.offTheTop).toBe(RESERVE_LADDER_FLOOR_TOKENS);
      expect(ladder.scaled).toBe(true);
    }
  });

  // The refusal for a window too small for its own system prompt fires before the ladder.
  it('a window that cannot hold its own system prompt is REFUSED, loudly, before any ladder', async () => {
    seedModel(2_000);
    for (let t = 1; t <= 3; t++) appendTurn();

    await expect(assembleContext(AGENT, MODEL)).rejects.toThrow(/does not fit its own budget/);
    await expect(assembleContext(AGENT, MODEL)).rejects.toThrow(/Fix one of the three/);
    // The refusal fires before the ladder, so no scaling warning may have been logged.
    expect(log.calls.warn.filter((a) => String(a[0]).includes('Post-budget reserves scaled down')))
      .toEqual([]);
  });

  it('THE REAL 16K BOX reaches that refusal, not the ladder — the whole tool surface is the cost', () => {
    // 14,000 stands in for the whole production tool surface, whose reserve outgrows the prompt.
    const real = contextWindowPolicy(SMALL, { toolPayloadTokens: 14_000, maxOutputTokens: 2048 });
    expect(real.assemblyBudgetTokens).toBeLessThan(MEASURED_SYSTEM_PROMPT_TOKENS);
  });
});
