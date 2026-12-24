// ════════════════════════════════════════════════════════════════════════════════════════
// t140 — THE MODEL ACTUALLY DIALED KEEPS THE LIVE CONVERSATION (tracker #13, the "45K family").
//
// ── THE WITNESS ─────────────────────────────────────────────────────────────────────────
// An auto-routed agent's turn was assembled for a 200,000-token stand-in (`'__auto__'` has no
// model row, so the window resolver fell back to 200K). The router then dialed a model whose
// declared window was far smaller. `reassembleForFitIfNeeded` only re-sized for a model that
// declared a provider CEILING, so for every ordinary routed pick the 200K-sized array went to
// the provider boundary unchanged — and the boundary's lane repair dropped whole lanes, lowest
// priority first, ending with `lane.fresh-tail`: the agent's ENTIRE live conversation. The call
// then went out holding the system prompt and almost nothing else. On the reporting box that
// is the run of calls whose prompt sat flat at ~45K while the model redid steps it could no
// longer see.
//
// ── THE DOORS THIS DRIVES (no inner function is called on its own) ──────────────────────
// The three calls the engine's `callLLM` step makes, in its order, against REAL migrations, a
// REAL assembler, the REAL window resolver, the REAL re-assemble helper and the REAL
// `callModel` with its provider-boundary validator. Only the transport at the very bottom is
// scripted (`callAnthropicViaSdk`, the in-tree agent-sdk transport), so what this file reads is the exact request a provider
// would have received.
//   1. `assembleContext(agentId, '__auto__')`   — what `assemble` runs for an auto-routed turn
//   2. `reassembleForFitIfNeeded({ modelId })`  — what `callLLM` runs once the router has picked
//   3. `callModel({ modelId, messages })`        — the dial, through the boundary validator
//
// v3.5 N42 (GitHub #25, the owner's design): an auto-routed agent runs every pick at ONE router window,
// topped at the smallest model on the light, standard and heavy tiers (here the 16K light pick). A tier
// model too small for the agent therefore makes the window too small for every pick — the clauses that
// put one on a tier now state that honest refusal, not a pass-over; a re-fit for a smaller pick happens
// only for a model the router reaches outside its tiers, which is where the M3 clause dials now.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));

vi.mock('../../../../../memory/embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));

/** Round 2 (N1): every card the owner is sent, so a clause can assert none was. */
const owner = vi.hoisted(() => ({ cards: [] as Array<{ type?: string; code?: string }> }));
vi.mock('../../../../../gateway/ws.js', () => ({
  broadcast: (e: { type?: string; code?: string }) => { owner.cards.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));

/** Round 2 (N1 / I1c): every model a context was ASSEMBLED for. Checking whether a fallback fits
 *  must not rebuild the context, so a pick that cannot hold the turn is never assembled for. */
const assembledFor = vi.hoisted(() => [] as string[]);
vi.mock('../../../../../memory/assembler.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../memory/assembler.js')>();
  return {
    ...actual,
    assembleContext: (agentId: string, modelId: string, ...rest: unknown[]) => {
      assembledFor.push(modelId);
      return (actual.assembleContext as (...a: unknown[]) => unknown)(agentId, modelId, ...rest);
    },
  };
});

/** The agent's tool payload, as the budget measures it. A fixed number so the arithmetic in
 *  this file is derivable by hand; `filterToolsForApiCall` is the transport's own list. */
// Every window below is a small box's shape plus 64,000, and the tools carry 0.96 × 64,000 more, so each fit
// is the small box's while every model clears the 64K floor (the names keep the small box's sizes).
const TOOL_PAYLOAD_TOKENS = 63_440;
vi.mock('../../../../../tools/tool-docs.js', async () => {
  const actual = await vi.importActual<typeof import('../../../../../tools/tool-docs.js')>('../../../../../tools/tool-docs.js');
  return {
    ...actual,
    measureAgentToolPayloadTokens: async () => TOOL_PAYLOAD_TOKENS,
    filterToolsForApiCall: () => [],
    getAgentAlwaysLoadedTools: () => [],
  };
});

/** THE SCRIPTED PROVIDER. Every request it receives is recorded verbatim. */
const provider = vi.hoisted(() => ({
  requests: [] as Array<{ prompt: string; options: Record<string, unknown> }>,
  /** Fix round 1: how many of the next requests fail on the wire (a transient error). */
  failNext: 0,
}));
// THE SCRIPTED PROVIDER, one level above the external SDK package: `callAnthropicViaSdk` (the
// in-tree transport `callModel` dials for an agent-sdk provider) records what it was handed and
// answers. Fix round 1: scripting the external package itself was measured to leak — under
// concurrent dynamic imports, one importer received the REAL Agent SDK, which launched the real
// CLI ("Not logged in"; nothing was sent). An in-tree module mock does not have that path.
vi.mock('../../../../../providers/anthropic-sdk.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callAnthropicViaSdk: async (params: { systemPrompt: string; messages: unknown[] }) => {
    const req = { prompt: '', options: { systemPrompt: `${params.systemPrompt}\n${JSON.stringify(params.messages)}` } as Record<string, unknown> };
    provider.requests.push(req);
    if ((provider as { failNext?: number }).failNext) {
      (provider as { failNext: number }).failNext--;
      throw new Error('socket hang up');
    }
    return { content: 'Noted.', toolCalls: [], inputTokens: 40, outputTokens: 12, stopReason: 'end_turn' };
  },
}));
// The external package needs no per-file net: `vitest.setup.ts` mocks it suite-wide to throw.

import { runMigrations } from '../../../../../db/migrations.js';
import { insertMessage } from '../../../../../memory/message-store.js';
import { assembleContext } from '../../../../../memory/assembler.js';
import { callModel, getContextWindow } from '../../../../model.js';
import { AssemblyValidationError } from '../../../../../memory/assembly-validation.js';
import { __resetBrakesForTests } from '../../../../../memory/compaction-brakes.js';
import type { PromptTurnContext } from '../../../../../prompt/assembler.js';
import { SystemPromptTooLargeError, contextWindowPolicy, CONTEXT_THRESHOLD, estimateTokens } from '../../../../../memory/budget.js';
import { buildAssemblyContext, assembleSystemFromRegistry } from '../../../../../prompt/registry/assembler.js';
import { reassembleForFitIfNeeded, estimateAssembledArrayTokens } from '../reassemble-for-fit.js';
import { __resetStarvedWindowsForTests } from '../../../../../memory/window-starvation-card.js';

const AGENT = 'agent-t140-routed';
/** Two routed models, both far below the 200K stand-in — the reporting box's shape. */
const HEAVY = 'm-routed-heavy';
const LIGHT = 'm-routed-light';
const HEAVY_WINDOW = 96_768;
/** Small enough that an array sized for the heavy pick cannot reach it unchanged:
 *  floor(0.96 × 16,384) − (2,000 tools + 4,096 output) leaves ~9.6K for a ~6K system prompt. */
const LIGHT_WINDOW = 80_384;

/** Fictional bodies (G1). Each row carries a marker so a request can be searched for it. */
const ASK = 'Please keep counting the crates on the north dock and tell me the running total.';
const REPLY = 'Counted another stack on the north dock; the running total is written on the board '
  + 'beside the ramp, and the damaged lids are set aside for the repair bench this afternoon. '
  + 'Nothing else has moved since the last count, and the pallets by the door are still sealed.';

/** A model that cannot hold this agent's system prompt and tools at all (not in a tier: a
 *  fallback pick or a mis-set override can still name it). */
const TINY = 'm-too-small';
const TINY_WINDOW = 72_192;
/** A roomy model the router never picks: an array assembled for it is the shape of a stale
 *  array reaching a smaller pick's boundary unchanged — the backstop case. */
const ROOMY = 'm-roomy-unrouted';
const ROOMY_WINDOW = 200_000;

const db = (): Database.Database => mockDb.current!;

/** The window whose assembly budget is `budget`, by the policy's own threshold and reserve. */
function windowWithBudget(budget: number): number {
  const { toolAndOutputReserve } = contextWindowPolicy(LIGHT_WINDOW, { toolPayloadTokens: TOOL_PAYLOAD_TOKENS, maxOutputTokens: 4096 });
  return Math.ceil((budget + toolAndOutputReserve) / CONTEXT_THRESHOLD);
}
/** A model too small for this agent: its budget is three quarters of the real system prompt, whatever its size. */
function tooSmallWindow(): number {
  return windowWithBudget(Math.floor(estimateTokens(assembleSystemFromRegistry(buildAssemblyContext(AGENT, LIGHT)).text) * 3 / 4));
}

function seedRoutedBox(): void {
  db().prepare(
    `INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
     VALUES ('prov-routed', 'Routed', 'anthropic', 'agent-sdk', 1, datetime('now'), datetime('now'))`,
  ).run();
  const model = db().prepare(
    `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
     VALUES (?, 'prov-routed', ?, 'sonnet', '["text","tools"]', ?, 4096, 1, datetime('now'), datetime('now'))`,
  );
  model.run(HEAVY, 'Routed Heavy', HEAVY_WINDOW);
  model.run(LIGHT, 'Routed Light', LIGHT_WINDOW);
  model.run(TINY, 'Too Small', TINY_WINDOW);
  model.run(ROOMY, 'Roomy, Unrouted', ROOMY_WINDOW);
  const tier = db().prepare('INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, 0)');
  tier.run('heavy', HEAVY);
  tier.run('standard', HEAVY);
  tier.run('light', LIGHT);
  db().prepare(
    `INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
     VALUES (?, 'Dock Counter', 'auto', 'idle', '{}', datetime('now'), datetime('now'))`,
  ).run(AGENT);
}

/** A long live conversation with no compaction ever: every row is in the live view. */
function seedConversation(turns: number, replyRepeat = 1): void {
  for (let t = 1; t <= turns; t++) {
    db().prepare(
      `INSERT OR IGNORE INTO turns (agent_id, turn_number, kind, started_at, ended_at, exit_reason, answered)
       VALUES (?, ?, 'user', datetime('now'), datetime('now'), 'answered', 1)`,
    ).run(AGENT, t);
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `[ask ${t}] ${ASK}`, turnNumber: t });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: `[reply ${t}] ${REPLY.repeat(replyRepeat)}`, turnNumber: t });
  }
}

/** Everything the provider was shown, as one string: the packed history and the prompt. */
function shown(req: { prompt: string; options: Record<string, unknown> }): string {
  return `${String(req.options.systemPrompt ?? '')}\n${req.prompt}`;
}

/** The engine's own three doors, in `callLLM`'s order, for one routed pick. */
async function dialAsRouted(pick: string): Promise<{ prompt: string; options: Record<string, unknown> }> {
  const assembled = await assembleContext(AGENT, '__auto__');
  const turnCtx = undefined as unknown as PromptTurnContext;
  const re = await reassembleForFitIfNeeded({
    agentId: AGENT, modelId: pick, messages: assembled.messages as never,
    systemPrompt: assembled.systemPrompt, volatileFrom: assembled.messages.length,
    assemblyTurnContext: turnCtx,
  });
  const messages = (re?.messages ?? assembled.messages) as never;
  const systemPrompt = re?.systemPrompt ?? assembled.systemPrompt;
  const before = provider.requests.length;
  await callModel({ agentId: AGENT, modelId: pick, messages, systemPrompt, tools: true });
  // Only the TURN's own request counts: since fix round 1 (M3) a re-fit that sets rows aside also
  // starts a background fold, whose summariser dials this same scripted provider.
  const turnRequests = provider.requests.slice(before).filter((r) => shown(r).includes('Runtime Information'));
  expect(turnRequests.length, 'the turn must have been dialed exactly once').toBe(1);
  return turnRequests[0];
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  provider.requests.length = 0;
  provider.failNext = 0;
  owner.cards.length = 0;
  assembledFor.length = 0;
  // Module state keyed by agent id: a low-yield brake armed by one clause's fold must not brake
  // the next clause's (the trap the t94 file documents).
  __resetBrakesForTests();
  __resetStarvedWindowsForTests();   // v3.5 N42: clauses card now, and the card is once per outage
  seedRoutedBox();
});

afterEach(async () => {
  // A re-fit that set rows aside starts a background fold (fix round 1, M3); let it settle
  // before the DB closes, so it cannot hold this agent's compaction lock into the next clause.
  const { backgroundDrains } = await import('../../../../shared-state.js');
  for (let i = 0; i < 400 && backgroundDrains.has(AGENT); i++) await new Promise((r) => setTimeout(r, 5));
  // And a FORCED condense (the boundary refusal's) holds the per-agent compaction lock without
  // the background latch: wait for that lock too, so it cannot skip the next clause's fold.
  const { withLock } = await import('../../../../../db/with-lock.js');
  await Promise.race([
    withLock(`compact:${AGENT}`, async () => undefined, { ifBusy: 'wait' }),
    new Promise((r) => setTimeout(r, 15_000)),
  ]);
  mockDb.current?.close();
  mockDb.current = null;
});

describe('t140 W1 — a routed pick below the 200K stand-in still receives the live conversation', () => {
  it('RED at 00a2b34d: the heavy pick is dialed WITHOUT the conversation (lane.fresh-tail dropped at the boundary)', async () => {
    seedConversation(250);
    const req = await dialAsRouted(HEAVY);
    const text = shown(req);
    // The newest ask is the one the model is answering; a mid-conversation reply is the
    // agent's own earlier work. Both live in `lane.fresh-tail` and nowhere else.
    // `includes` rather than `toContain`: a failure must not dump the whole system prompt.
    expect(text.includes('[ask 250]'), 'the newest ask must reach the dialed model').toBe(true);
    expect(text.includes('[reply 249]'), 'the agent\'s own recent work must reach the dialed model').toBe(true);
  });

  it('the light pick, smaller still, keeps the newest exchange too', async () => {
    seedConversation(250);
    const req = await dialAsRouted(LIGHT);
    const text = shown(req);
    expect(text.includes('[ask 250]'), 'the newest ask must reach the dialed model').toBe(true);
    expect(text.includes('[reply 249]'), 'the agent\'s own recent work must reach the dialed model').toBe(true);
  });

  it('the re-fitted call keeps the picture the person just sent', async () => {
    db().prepare('UPDATE agents SET model_id = ? WHERE id = ?').run(ROOMY, AGENT);   // a fixed model's array, re-fitted for a smaller pick
    db().prepare('UPDATE models SET context_window = 128000 WHERE id = ?').run(HEAVY);   // roomy enough for a picture
    seedConversation(250, 4);
    const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'refit-picture-'));
    try {
      const file = path.join(dir, 'crate.png');
      fs.writeFileSync(file, 'crate picture');
      insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'What is in this picture?', turnNumber: 251,
        attachments: JSON.stringify([{ fileId: 'f', filename: 'crate.png', mimeType: 'image/png', size: 13, path: file, category: 'image' }]) });
      const assembled = await assembleContext(AGENT, ROOMY);
      const re = await reassembleForFitIfNeeded({
        agentId: AGENT, modelId: HEAVY, messages: assembled.messages as never,
        systemPrompt: assembled.systemPrompt, volatileFrom: assembled.messages.length,
        assemblyTurnContext: undefined as unknown as PromptTurnContext,
      });
      expect(re, 'the array must have been rebuilt').not.toBeNull();
      expect(JSON.stringify(re!.messages).includes(Buffer.from('crate picture').toString('base64'))).toBe(true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('the auto-routed window is a REAL routed window, never the 200K stand-in', () => {
    // v3.5 N42: THE ROUTER WINDOW — the smallest tier model's window, the one every pick runs at.
    expect(getContextWindow('__auto__')).toBe(LIGHT_WINDOW);
  });

  it('a pick whose window cannot hold the system prompt and tools FAILS LOUD with a named defect, and nothing is dialed', async () => {
    // floor(0.96 × 8,192) − (2,000 tools + 4,096 output) = 1,768 tokens for a ~6K system
    // prompt. No array can be right for this model, so the honest answer is the named refusal
    // the assembler already owns (`SystemPromptTooLargeError`, which also cards the person),
    // never a dial with the conversation cut out of it.
    seedConversation(40);
    const assembled = await assembleContext(AGENT, '__auto__');
    await expect(reassembleForFitIfNeeded({
      agentId: AGENT, modelId: TINY, messages: assembled.messages as never,
      systemPrompt: assembled.systemPrompt, volatileFrom: assembled.messages.length,
      assemblyTurnContext: undefined as unknown as PromptTurnContext,
    })).rejects.toBeInstanceOf(SystemPromptTooLargeError);
    expect(provider.requests.length).toBe(0);
  });
});

describe('t140 — the provider boundary never ships an assembly without the live conversation', () => {
  /** Rows a summary now covers, polled because the condense the boundary starts runs in the
   *  background (it calls a model, and a dial must not wait on it). */
  async function summarisedRows(minimum: number): Promise<number> {
    for (let i = 0; i < 400; i++) {
      const n = (db().prepare(
        'SELECT COUNT(*) AS n FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id WHERE s.agent_id = ?',
      ).get(AGENT) as { n: number }).n;
      if (n >= minimum) return n;
      await new Promise((r) => setTimeout(r, 5));
    }
    return 0;
  }

  it('RED at 00a2b34d: an array too big for the dialed window is lane-repaired down to no conversation and SENT', async () => {
    seedConversation(250);
    // Assembled for a 200K model, dialed on the 32K heavy pick with no re-assembly in between:
    // the boundary is the only thing left between this array and the provider. (N42: an auto agent is
    // never sized above the router window, so the stale 200K array is built while it is pinned to it.)
    db().prepare('UPDATE agents SET model_id = ? WHERE id = ?').run(ROOMY, AGENT);
    const assembled = await assembleContext(AGENT, ROOMY);
    db().prepare("UPDATE agents SET model_id = 'auto' WHERE id = ?").run(AGENT);
    const before = provider.requests.length;
    let thrown: unknown = null;
    try {
      await callModel({ agentId: AGENT, modelId: HEAVY, messages: assembled.messages as never, systemPrompt: assembled.systemPrompt, tools: true });
    } catch (e) { thrown = e; }

    // FAIL LOUD, BY NAME. A repair that would need the live conversation is not a repair.
    expect(thrown, 'the dial must refuse rather than send').toBeInstanceOf(AssemblyValidationError);
    expect((thrown as AssemblyValidationError).code).toBe('LIVE_CONVERSATION_PROTECTED');
    // NOTHING WAS SHIPPED WITHOUT IT: the turn's dial never reached the provider.
    const turnRequests = provider.requests.slice(before).filter((r) => shown(r).includes('Dock Counter') || shown(r).includes('Runtime Information'));
    expect(turnRequests.length).toBe(0);
    // NO DEAD END (OR-COMPACT-1): the refusal starts condensing against the dialed window, so
    // the next assembly is smaller. Rows outside the 32K pick's live floor get a summary.
    expect(await summarisedRows(1)).toBeGreaterThan(0);
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════
// FIX ROUND 1 — I1: a FALLBACK pick, and the BUDGET redirect, are re-fitted to their own window
// before the call (review I1). Door: `callWithRetryAndFallback`, the engine's dial step, with
// the real router, the real re-fit, the real `callModel` and its boundary.
// ════════════════════════════════════════════════════════════════════════════════════════
import { callWithRetryAndFallback, type ModelCallInputs } from '../model-call.js';
import { initState } from '../../../state.js';

async function dialStep(firstPick: string): Promise<Awaited<ReturnType<typeof callWithRetryAndFallback>>> {
  const assembled = await assembleContext(AGENT, '__auto__');
  const state = initState({
    agentId: AGENT, contextWindow: getContextWindow('__auto__'), isAutoRouted: true, configuredModelId: 'auto',
    turnNumber: 251,
    lastUserMessageContent: 'keep counting', lastUserMessageId: null,
    inboundChannel: 'dashboard', inboundContext: null,
  });
  const input: ModelCallInputs = {
    agentId: AGENT, turnCtx: {} as ModelCallInputs['turnCtx'], turnNumber: 251, messageId: 'msg-t140-fallback',
    messages: assembled.messages as ModelCallInputs['messages'], systemPrompt: assembled.systemPrompt,
    isAutoRouted: true, isA2ATurn: false, excludedModels: [],
    revertTriggerStampOnAbort: () => undefined, routerTier: 'heavy',
    counterparty: { kind: 'user' } as ModelCallInputs['counterparty'],
    volatileFrom: assembled.messages.length,
    assemblyTurnContext: undefined as unknown as PromptTurnContext,
  };
  return callWithRetryAndFallback(state, firstPick, input);
}

/** t194 (owner decision 7b): the protected recent part is TOKENS — the newest half of the tail's room — not
 *  the 24-row rung. So what any fold took of the rows a request showed is a PREFIX of its older half, and
 *  the newer half is never folded (they were "never into the 16K floor", in rows). */
function expectTheNewerHalfOfTheViewKept(request: unknown): void {
  const folded = new Set((db().prepare(
    'SELECT substr(m.content, 1, 14) AS c FROM summary_messages sm JOIN messages m ON m.id = sm.message_id WHERE m.agent_id = ?',
  ).all(AGENT) as Array<{ c: string }>).map((r) => /\[(ask|reply) \d+\]/.exec(r.c)?.[0]));
  // Chronological and once each: the served ask may be re-emitted at the front of the live tail.
  const order = (t: string): number => Number(/\d+/.exec(t)![0]) * 2 + (t.startsWith('[reply') ? 1 : 0);
  const shown = [...new Set(JSON.stringify(request).match(/\[(ask|reply) \d+\]/g) ?? [])].sort((a, b) => order(a) - order(b));
  const firstKept = shown.findIndex((t) => !folded.has(t));
  expect(shown.length, 'non-vacuity: the request showed the conversation').toBeGreaterThan(0);
  expect(shown.slice(firstKept).filter((t) => folded.has(t)), 'what was folded is a prefix of the view').toEqual([]);
  expect(firstKept, 'and never its newer half').toBeLessThanOrEqual(Math.floor(shown.length / 2));
}

function summarisedRowCount(): number {
  return (db().prepare(
    'SELECT COUNT(*) AS n FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id WHERE s.agent_id = ?',
  ).get(AGENT) as { n: number }).n;
}

describe('t140 fix round 1 — I1: the fallback and the budget redirect are re-fitted to their own window', () => {
  it('a smaller FALLBACK after the first pick fails on the wire succeeds, with the conversation, and forces no condense', async () => {
    seedConversation(250);
    provider.failNext = 1;   // the heavy (32K) pick dies on the wire; the router falls back to the 16K pick
    const out = await dialStep(HEAVY);
    expect(out.abandoned).toBeUndefined();
    if (out.abandoned) return;
    expect(out.modelId).toBe(LIGHT);
    expect(shown(provider.requests[provider.requests.length - 1]).includes('[ask 250]')).toBe(true);
    // No FORCED full condense (that folds every row outside the 16K pick's 24-row floor). What
    // may run is the routine fold of the rows the re-fit set aside for that window (M3) — the
    // rows the 16K view's own row ceiling is cutting — and never into the floor.
    const { backgroundDrains } = await import('../../../../shared-state.js');
    for (let i = 0; i < 400 && backgroundDrains.has(AGENT); i++) await new Promise((r) => setTimeout(r, 5));
    const total = (db().prepare('SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?').get(AGENT) as { n: number }).n;
    expect(summarisedRowCount(), 'not the forced full condense').toBeLessThan(total);
    expectTheNewerHalfOfTheViewKept(provider.requests.filter((r) => shown(r).includes('Runtime Information')).pop());
  });

  it('v3.5 N42: a too-small model on the light tier makes the one router window too small for the agent: refused by name, nothing dialled', async () => {
    // Round 3: replies long enough that the heavy pick's array (~25K) is over BOTH light
    // candidates' fill lines, so the fit-aware selection comes back empty and the RESCUE runs.
    seedConversation(250, 4);
    // A too-small model ahead of the 16K one in the light tier: it cannot hold this agent's system
    // prompt and tools at all, so the one router window cannot either.
    const SMALLER = 'm-routed-smaller';
    db().prepare(
      `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
       VALUES (?, 'prov-routed', 'Routed Smaller', 'sonnet', '["text","tools"]', ?, 4096, 1, datetime('now'), datetime('now'))`,
    ).run(SMALLER, tooSmallWindow());
    db().prepare("UPDATE router_tier_models SET priority = 1 WHERE tier_id = 'light' AND model_id = ?").run(LIGHT);
    db().prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('light', ?, 0)").run(SMALLER);
    provider.failNext = 1;
    await expect(dialStep(HEAVY)).rejects.toBeInstanceOf(SystemPromptTooLargeError);
    expect(provider.requests.length, 'nothing was dialled at a window that cannot hold the agent').toBe(0);
  });

  it('v3.5 N42: the same too-small tier model with a short conversation: still refused by name, because the window, not the conversation, is too small', async () => {
    // A SHORT conversation: the window's budget is below the system prompt alone, so it refuses by name.
    seedConversation(5);
    const SMALLER = 'm-routed-smaller';
    db().prepare(
      `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
       VALUES (?, 'prov-routed', 'Routed Smaller', 'sonnet', '["text","tools"]', ?, 4096, 1, datetime('now'), datetime('now'))`,
    ).run(SMALLER, tooSmallWindow());
    db().prepare("UPDATE router_tier_models SET priority = 1 WHERE tier_id = 'light' AND model_id = ?").run(LIGHT);
    db().prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('light', ?, 0)").run(SMALLER);
    provider.failNext = 1;
    await expect(dialStep(HEAVY)).rejects.toBeInstanceOf(SystemPromptTooLargeError);
    expect(provider.requests.length).toBe(0);
  });

  it('the BUDGET redirect to a free model re-fits the array before it dials, and the turn succeeds', async () => {
    seedConversation(250);
    // The heavy pick is paid and the day's budget is spent, so `callModel` redirects to the only
    // free model — the 16K pick — inside the same call.
    db().prepare('UPDATE models SET input_cost_per_m = 3, output_cost_per_m = 15 WHERE id = ?').run(HEAVY);
    db().prepare('UPDATE models SET input_cost_per_m = 0, output_cost_per_m = 0 WHERE id IN (?, ?, ?)').run(LIGHT, TINY, ROOMY);
    db().prepare("UPDATE models SET is_enabled = 0 WHERE id IN (?, ?)").run(TINY, ROOMY);
    db().prepare("INSERT OR REPLACE INTO budgets (id, scope, limit_usd, period) VALUES ('global_daily', 'global', 0, 'daily')").run();
    const out = await dialStep(HEAVY);
    expect(out.abandoned).toBeUndefined();
    if (out.abandoned) return;
    expect(shown(provider.requests[provider.requests.length - 1]).includes('[ask 250]')).toBe(true);
    // The redirect ITSELF carried a fitted array, so the FIRST call succeeded. Had the boundary
    // refused it, the auto-router's fallback would have rescued the turn on a second attempt
    // and reported the fallback's id — which is why this is asserted, not inferred from success.
    expect(out.modelId, 'the turn was answered inside the first call, by the redirect').toBe(HEAVY);
  });
});

describe('t140 fix round 1 — M1: a pick that cannot hold even the system prompt refuses as UNREPAIRABLE and starts no condense', () => {
  it('the refusal names the right defect, and no forced condense is fired for a window no condense can help', async () => {
    seedConversation(40);
    const assembled = await assembleContext(AGENT, '__auto__');
    let thrown: unknown = null;
    try {
      await callModel({ agentId: AGENT, modelId: TINY, messages: assembled.messages as never, systemPrompt: assembled.systemPrompt, tools: true });
    } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(AssemblyValidationError);
    expect((thrown as AssemblyValidationError).code).toBe('UNREPAIRABLE');
    await new Promise((r) => setTimeout(r, 200));
    expect(summarisedRowCount()).toBe(0);
  });
});

describe('t140 fix round 1 — M3: a single-call turn routed to a smaller pick folds what its re-fit set aside, for that window', () => {
  it('a smaller pick\'s re-fit sets rows aside, and exactly those are folded before it is dialed (round 2: awaited, through the assembly door)', async () => {
    seedConversation(250);
    // v3.5 N42: every TIER pick runs at the 16K router window, so no tier pick is re-fitted. A pick the
    // router reaches outside its tiers (the budget's free redirect) can still be smaller: here one whose
    // budget lies halfway between the real system prompt and the array as the router window built it.
    const OFF_TIER = 'm-off-tier-smaller';
    const asBuilt = await assembleContext(AGENT, '__auto__');
    const prompt = estimateTokens(asBuilt.systemPrompt);
    addModel(OFF_TIER, windowWithBudget(Math.floor((prompt + estimateAssembledArrayTokens(asBuilt.systemPrompt, asBuilt.messages as never)) / 2)));
    const dialed = await dialAsRouted(OFF_TIER);
    const summarisedAtDial = summarisedRowCount();
    let folded = 0;
    // Polled with a generous bound: under a loaded full suite the background fold (archive,
    // chunking, the scripted summariser) has been measured to need more than two seconds.
    for (let i = 0; i < 1000 && folded === 0; i++) { await new Promise((r) => setTimeout(r, 10)); folded = summarisedRowCount(); }
    expect(folded, 'the rows the smaller view set aside were folded for that window').toBeGreaterThan(0);
    // Round 2: folded BEFORE the dial — the turn's own request already sat behind the summary.
    expect(summarisedAtDial, 'folded before the pick was dialed, not after').toBeGreaterThan(0);
    const total = (db().prepare('SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?').get(AGENT) as { n: number }).n;
    expect(folded, 'and never everything').toBeLessThan(total);
    expectTheNewerHalfOfTheViewKept(dialed);
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════
// ROUND 2 (re-review N1, I1c, exhaustion). Checking whether a fallback can hold the turn is a
// question, not an assembly: it must not rebuild the context and must not send the owner the
// "this agent cannot hold a conversation" card, which says the agent is broken until someone
// reconfigures it. That card is for when no model is left; a turn the next pick answers is fine.
// ════════════════════════════════════════════════════════════════════════════════════════
function addModel(id: string, window: number): void {
  db().prepare(
    `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
     VALUES (?, 'prov-routed', ?, 'sonnet', '["text","tools"]', ?, 4096, 1, datetime('now'), datetime('now'))`,
  ).run(id, `Routed ${window}`, window);
}
function lightTierIs(...ids: string[]): void {
  db().prepare("DELETE FROM router_tier_models WHERE tier_id = 'light'").run();
  ids.forEach((id, i) => db().prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('light', ?, ?)").run(id, i));
}
const windowCards = (): number => owner.cards.filter((c) => c.code === 'WINDOW_TOO_SMALL').length;

describe('t140 round 2 — N1: a too-small fallback is passed over quietly when a later pick answers', () => {
  it('v3.5 N42: a too-small pick on the light tier is the router window, too small for the agent: refused by name and the true card, never a pick dialled', async () => {
    seedConversation(5);
    addModel('m-routed-small', tooSmallWindow());
    lightTierIs('m-routed-small', LIGHT);
    provider.failNext = 1;
    await expect(dialStep(HEAVY)).rejects.toBeInstanceOf(SystemPromptTooLargeError);
    expect(provider.requests.length).toBe(0);
    expect(windowCards(), 'the card is true: at the one router window the agent cannot hold a conversation').toBe(1);
  });
});

describe('t140 round 2 — I1c: the selector judges each candidate against its own window', () => {
  it('v3.5 N42: the 14K tier model is the router window, so the turn is built for it and the 14K fallback holds it (nothing is passed over)', async () => {
    seedConversation(250);
    // 14K holds the system prompt and tools (so only the SELECTOR's window check can pass it
    // over), but not this turn as built; 64K holds the turn as built.
    addModel('m-routed-14k', 78_336);
    addModel('m-routed-64k', 129_536);
    lightTierIs('m-routed-14k', 'm-routed-64k');
    provider.failNext = 1;
    const out = await dialStep(HEAVY);
    expect(out.abandoned).toBeUndefined();
    if (out.abandoned) return;
    expect(out.modelId, 'the first light candidate holds the turn: it was built for the one window').toBe('m-routed-14k');
    expect(shown(provider.requests[provider.requests.length - 1]).includes('[ask 250]')).toBe(true);
  });
});

describe('t140 round 2 — when every fallback is too small, the owner is told THAT, not the first wire error', () => {
  it('v3.5 N42: the 8K and a too-small light model make the router window too small: the turn fails naming the window cause before any dial, with the true card', async () => {
    seedConversation(5);
    addModel('m-routed-small', tooSmallWindow());
    lightTierIs(TINY, 'm-routed-small');
    provider.failNext = 1;
    let thrown: unknown = null;
    try { await dialStep(HEAVY); } catch (e) { thrown = e; }
    expect(thrown, 'names the real cause: the window cannot hold the system prompt').toBeInstanceOf(SystemPromptTooLargeError);
    expect(provider.requests.length, 'nothing was dialled').toBe(0);
    expect(windowCards(), 'at the one router window the agent cannot hold a conversation: the card is true').toBe(1);
  });
});
