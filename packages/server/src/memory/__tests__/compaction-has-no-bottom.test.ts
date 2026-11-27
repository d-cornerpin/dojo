// Proves compaction has no bottom: a forced pass never ends as a dead end,
// each failure names its stage, and the owner is carded at most once per outage.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-or-compact-1', 'dojo.db'),
  };
});

// The logger is mocked so a pass's defect line, its level and its fields can be asserted.
interface LogLine { level: string; component: string; message: string; meta: Record<string, unknown> }
const logLines: LogLine[] = [];
vi.mock('../../logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../logger.js')>();
  const at = (component: string, level: string) =>
    (message: string, meta?: Record<string, unknown>): void => {
      logLines.push({ level, component, message, meta: meta ?? {} });
    };
  return {
    ...actual,
    createLogger: (component: string) => ({
      debug: at(component, 'debug'), info: at(component, 'info'),
      warn: at(component, 'warn'), error: at(component, 'error'),
    }),
  };
});

const defectLines = (): LogLine[] => logLines.filter(l => l.message.startsWith('COMPACTION_DEFECT'));

const frames: Array<{ type: string; code?: string; error?: string; retryable?: boolean; agentId?: string }> = [];
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: { type: string; code?: string; error?: string; retryable?: boolean; agentId?: string }) => { frames.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));

// The summariser seam records each call, so a clause can assert the real prompt that was sent.
interface SummaryCall { depth: number; targetTokens: number; contentTokens: number; prompt: string; spanOpen?: boolean }
const calls: SummaryCall[] = [];
type Answer = (p: { depth: number; targetTokens: number; content: string }) =>
  Promise<{ ok: true; text: string; tokenCount: number } | { ok: false; reason: string }>;

const producesWhatItWasAskedFor: Answer = async (p) => ({
  ok: true, text: 's'.repeat(p.targetTokens * 4), tokenCount: p.targetTokens,
});
const refuses: Answer = async () => ({ ok: false, reason: 'summarizer returned empty text' });

let answer: Answer = producesWhatItWasAskedFor;

vi.mock('../summarize.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../summarize.js')>();
  return {
    ...actual,
    generateSummary: async (p: { depth: number; targetTokens: number; content: string; spanOpen?: boolean }) => {
      calls.push({
        depth: p.depth, targetTokens: p.targetTokens, spanOpen: p.spanOpen,
        contentTokens: Math.ceil(p.content.length / 4),
        prompt: actual.getDepthPrompt(p.depth, p.targetTokens),
      });
      return answer(p);
    },
  };
});

import { runMigrations } from '../../db/migrations.js';
import { checkAndCompact, estimateAssembledTokens } from '../compaction.js';
import { compactionIsBraked, __resetBrakesForTests } from '../compaction-brakes.js';
import { compactionFailureReason } from '../compaction-defect.js';
import { __resetEstimateCacheForTests } from '../assembled-estimate-cache.js';
import {
  noteProviderFailure, permanentFailureReason,
  providerBreaker, __resetBreakersForTests,
} from '../../providers/billing-breaker.js';
import { classifyProviderError } from '../../agent/provider-error.js';
import { heldSummaryTokens } from './helpers/held-summary-tokens.js';

const AGENT = 'agent-no-bottom';
const PROVIDER = 'prov-under-test';
const MODEL_64K = 'm-cloud-64k';
const FRESH_TAIL_ROWS = 40;
// Small so the tail stays inside the protected recent part and these clauses test condensation alone.
const TAIL_TOKENS_EACH = 100;
// The breaker classification runs on this exact provider error shape.
const HTTP_402 = 'API error 402: {"error":{"message":"Insufficient Balance","type":"insufficient_balance"}}';

function seedBox(): void {
  const db = mockDb.current!;
  db.prepare("INSERT OR IGNORE INTO providers (id, name, type, auth_type) VALUES (?, 'Under Test', 'openai-compatible', 'api_key')").run(PROVIDER);
  db.prepare(
    `INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, context_window, pricing_unit, cost_per_unit)
     VALUES (?, ?, 'Cloud 64K', 'cloud/64k', '["text"]', 1, 65536, 'token', 0)`,
  ).run(MODEL_64K, PROVIDER);
  db.prepare("INSERT OR IGNORE INTO agents (id, name, model_id, status, session_started_at) VALUES (?, 'Box Under Test', ?, 'idle', '1970-01-01')")
    .run(AGENT, MODEL_64K);
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, agent_id, role, lane, content, display_kind, display_tier,
                           turn_number, provenance, authorized, token_count, created_at)
     VALUES (?, ?, 'assistant', 'owner', ?, 'agent-text', 'agent-only', 1, 'live', 1, ?, ?)`,
  );
  const body = 's'.repeat(TAIL_TOKENS_EACH * 4);
  const tx = db.transaction(() => {
    for (let i = 0; i < FRESH_TAIL_ROWS; i += 1) {
      insertMsg.run(`msg-${i}`, AGENT, body, TAIL_TOKENS_EACH, Date.now() - (FRESH_TAIL_ROWS - i) * 1000);
    }
  });
  tx();
}

// Real summaries always cover messages, so a seeded summary that covered none is a false shape.
function linkSeededSummaries(ids: readonly string[]): void {
  const db = mockDb.current!;
  const oldest = db.prepare(
    'SELECT id FROM messages WHERE agent_id = ? ORDER BY created_at ASC LIMIT 1',
  ).get(AGENT) as { id: string } | undefined;
  if (!oldest) return;
  const link = db.prepare(
    'INSERT OR IGNORE INTO summary_messages (summary_id, message_id) VALUES (?, ?)',
  );
  for (const id of ids) link.run(id, oldest.id);
}

// Put `count` already-written summaries at `depth` into this agent's context.
function seedSummaries(count: number, depth: number, tokensEach: number): void {
  const db = mockDb.current!;
  const insert = db.prepare(
    `INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      const at = new Date(Date.now() - (count - i) * 60_000).toISOString();
      insert.run(`sum-d${depth}-${i}`, AGENT, depth, depth === 0 ? 'leaf' : 'condensed',
        's'.repeat(tokensEach * 4), tokensEach, at, at, at);
    }
  });
  tx();
  linkSeededSummaries(Array.from({ length: count }, (_, i) => `sum-d${depth}-${i}`));
}

// Seed top-level summaries at explicit, possibly different depths.
function seedMixed(rows: ReadonlyArray<{ depth: number; tokens: number }>): void {
  const db = mockDb.current!;
  const insert = db.prepare(
    `INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const tx = db.transaction(() => {
    rows.forEach((r, i) => {
      const at = new Date(Date.now() - (rows.length - i) * 60_000).toISOString();
      insert.run(`mix-${i}-d${r.depth}`, AGENT, r.depth, r.depth === 0 ? 'leaf' : 'condensed',
        's'.repeat(r.tokens * 4), r.tokens, at, at, at);
    });
  });
  tx();
  linkSeededSummaries(rows.map((r, i) => `mix-${i}-d${r.depth}`));
}

// What the single estimate says the assembler will admit of this agent's summaries.
async function admitted(): Promise<number> {
  return (await estimateAssembledTokens(AGENT, 65_536, MODEL_64K)).summaryTokens;
}

// The raw token cost of the summaries the agent actually holds.
const held = (): number => heldSummaryTokens(mockDb.current!, AGENT);

// The distinct depths present in the summary DAG, deepest first.
function depthsWritten(): number[] {
  return (mockDb.current!.prepare('SELECT DISTINCT depth FROM summaries WHERE agent_id = ? ORDER BY depth DESC')
    .all(AGENT) as Array<{ depth: number }>).map(r => r.depth);
}

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  frames.length = 0;
  calls.length = 0;
  logLines.length = 0;
  answer = producesWhatItWasAskedFor;
  __resetBrakesForTests();
  __resetEstimateCacheForTests();
  __resetBreakersForTests();
  seedBox();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  vi.useRealTimers();
});

// §1: a forced pass never merges summaries the assembler's view leaves out of sight.
describe('§1 a forced pass never merges summaries the view leaves out', () => {
  it('eight summaries over the lane: no call, every note kept as it was, nothing refused', async () => {
    seedSummaries(8, 0, 6_000);
    const before = held();
    expect(before, 'non-vacuity').toBeGreaterThan(await admitted());

    const result = await checkAndCompact(AGENT, MODEL_64K, 65_536, { force: true });

    expect(calls.length, 'no merge call').toBe(0);
    expect(depthsWritten(), 'first-level notes only').toEqual([0]);
    expect(held(), 'and each is kept as it was').toBe(before);
    expect(compactionFailureReason(AGENT), 'nothing refused: there is nothing to repair').toBeNull();
  });

  it('a lone small summary the view cannot admit: no call, no defect, no card (t269: the floor stage is gone)', async () => {
    seedSummaries(1, 0, 500);
    // A window whose own prompt and reserve leave the summaries lane less than the note admits.
    mockDb.current!.prepare('UPDATE messages SET token_count = 1 WHERE agent_id = ?').run(AGENT);
    const { view } = await estimateAssembledTokens(AGENT, 65_536, MODEL_64K);
    const tight = Math.ceil((view.systemTokens + view.reserveTokens + 1_000) / 0.96);
    __resetEstimateCacheForTests();
    expect(held(), 'non-vacuity: a small summary that still will not be admitted')
      .toBeGreaterThan((await estimateAssembledTokens(AGENT, tight, MODEL_64K)).summaryTokens);

    await checkAndCompact(AGENT, MODEL_64K, tight, { force: true });

    expect(calls.length, 'the engine must not dial a model to rewrite a lone note').toBe(0);
    expect(compactionFailureReason(AGENT)).toBeNull();
    expect(frames.filter(f => f.type === 'chat:error'), 'and the owner is shown nothing').toEqual([]);
  });
});

// §3: a failing compaction is a repairable defect, and the owner gets one card, not a stack.
describe('§3 a failing compaction is a repairable defect, never a dead end', () => {
  // The breaker's own card already named the outage, so compaction must not stack a second one.
  it('the summary writer being down names the reason ONCE — the breaker\'s card, not a second one', async () => {
    seedSummaries(8, 0, 6_000);
    noteProviderFailure(PROVIDER, HTTP_402, AGENT);
    noteProviderFailure(PROVIDER, HTTP_402, AGENT);
    expect(providerBreaker(PROVIDER), 'precondition: the provider is known dead').toBeTruthy();
    frames.length = 0;   // count only the cards compaction adds, not the breaker's own

    await checkAndCompact(AGENT, MODEL_64K, 65_536, { force: true });

    expect(calls.length, 'nothing is built for a provider known to be dead').toBe(0);
    expect(compactionFailureReason(AGENT), 'the stage is named for repair').toBe('summary_writer_unavailable');
    expect(frames.filter(f => f.type === 'chat:error'), 'and no card is stacked on the breaker\'s').toEqual([]);
    expect(compactionIsBraked(AGENT, true)).toBe(false);
    await checkAndCompact(AGENT, MODEL_64K, 65_536, { force: true });
    expect(calls.length, 'the next emergency builds nothing either').toBe(0);
  });

  // The wrapped message alone proves nothing; the throw site's own status facts open the breaker.
  it('a WRAPPED 402 still opens the breaker, because the SDK\'s own facts travel with it', () => {
    const wrapped = 'OpenAI call failed: 402 Payment Required';
    const facts = classifyProviderError({ status: 402, message: '402 Payment Required' });
    expect(facts.basis, 'precondition: the SDK read the status off a real field').toBe('status');

    expect(noteProviderFailure(PROVIDER, wrapped, AGENT, facts), 'one is only counted').toBeNull();
    expect(noteProviderFailure(PROVIDER, wrapped, AGENT, facts)?.reason, 'the facts carry the verdict').toBe('no_balance');
    expect(providerBreaker(PROVIDER), 'two of them open the breaker, as they always did').toBeTruthy();

    expect(permanentFailureReason(wrapped), 'the wrapped prose alone carries no evidence at all').toBeNull();
    expect(permanentFailureReason('402 Payment Required')).toBe('no_balance');
  });

  it('when the TAIL is the bloat, a forced pass folds it — the token floor, not a 40-row dead end', async () => {
    const db = mockDb.current!;
    db.prepare('UPDATE messages SET token_count = 4000 WHERE agent_id = ?').run(AGENT);
    __resetEstimateCacheForTests();
    const est = await estimateAssembledTokens(AGENT, 65_536, MODEL_64K);
    expect(est.view.tailTokens, 'non-vacuity: the live tail is far over its room').toBeGreaterThan(est.view.tailRoomTokens);
    expect(held(), 'and the summaries are not the problem — there are none').toBe(0);

    const result = await checkAndCompact(AGENT, MODEL_64K, 65_536, { force: true });

    expect(result.leafCreated, 'the rows before the protected recent part are folded').toBeGreaterThan(0);
    expect(compactionFailureReason(AGENT), 'and it is not a failing compaction').not.toBe('no_yield');
    expect(defectLines(), 'a pass that succeeds logs no defect line').toEqual([]);
    expect(frames.filter(f => f.type === 'chat:error'), 'the owner is not blamed for a tail the platform grew').toEqual([]);
  });

  // A fold marks only its last chunk open, so a refusal there holds that span until it closes.
  it('S6: only the fold\'s last leaf chunk is marked open', async () => {
    mockDb.current!.prepare('UPDATE messages SET token_count = 4000 WHERE agent_id = ?').run(AGENT);
    __resetEstimateCacheForTests();
    await checkAndCompact(AGENT, MODEL_64K, 65_536, { force: true });
    const leaves = calls.filter((c) => c.depth === 0).map((c) => c.spanOpen === true);
    expect(leaves.length, 'non-vacuity: the fold wrote more than one chunk').toBeGreaterThan(1);
    expect(leaves).toEqual([...Array(leaves.length - 1).fill(false), true]);
  });
});

// §4: an ordinary agent under budget spends nothing new and stays responsive.
describe('§4 what an ordinary agent pays, and what stays responsive', () => {
  // Under budget the whole entry point stays inert: no call, no row, one estimate.
  it('an agent under no pressure pays nothing new per turn', async () => {
    seedSummaries(2, 0, 1_000);
    expect(held(), 'precondition: this agent fits comfortably').toBeLessThanOrEqual(await admitted());
    __resetEstimateCacheForTests();

    const result = await checkAndCompact(AGENT, MODEL_64K, 65_536);

    expect(result).toEqual({ leafCreated: 0, tokensReclaimed: 0 });
    expect(calls.length, 'no summariser call').toBe(0);
    expect(depthsWritten(), 'no new summary row').toEqual([0]);
    expect(compactionIsBraked(AGENT, false), 'a quiet turn must not arm a brake').toBe(false);
  });

  // The clear door, driven as a real reset does it: archive first, then move the boundary.
  it('a session reset mid-brake clears it on the spot', async () => {
    answer = refuses;
    seedSummaries(8, 0, 6_000);
    await checkAndCompact(AGENT, MODEL_64K, 65_536, { force: true });
    expect(compactionIsBraked(AGENT, true), 'precondition: braked on a refusing summariser').toBe(true);

    const { archiveAgentConversation } = await import('../../vault/archive.js');
    archiveAgentConversation(AGENT, true);
    mockDb.current!.prepare('UPDATE agents SET session_started_at = ? WHERE id = ?')
      .run(new Date().toISOString(), AGENT);

    expect(compactionIsBraked(AGENT, true), 'a reset deserves a fresh start').toBe(false);
    expect(compactionFailureReason(AGENT), 'and carries no failure note forward').toBeNull();
  });

  it('the census for the word lives in the freeze file — this is the cross-reference', () => {
    // The INCOMPRESSIBLE census lives in the freeze file's §2, kept there rather than duplicated.
    expect(true).toBe(true);
  });
});

// §0: the fixtures themselves are shapes a real box can produce.
describe('§0 the FIXTURES themselves are shapes a real box can produce (t111-B2)', () => {
  // Without this clause the seeder's summary-to-message links could vanish silently.
  it('⚠ a seeded summary COVERS a message, rather than covering nothing', () => {
    seedSummaries(3, 0, 1_000);

    const db = mockDb.current!;
    const summaries = db.prepare('SELECT id FROM summaries WHERE agent_id = ?').all(AGENT) as Array<{ id: string }>;
    expect(summaries.length, 'non-vacuity: the seeder must have written summaries').toBe(3);

    const links = db.prepare(
      'SELECT summary_id, message_id FROM summary_messages WHERE summary_id IN (SELECT id FROM summaries WHERE agent_id = ?)',
    ).all(AGENT) as Array<{ summary_id: string; message_id: string }>;
    expect(links.length, 'every seeded summary must cover a message').toBe(3);

    const msgIds = new Set((db.prepare('SELECT id FROM messages WHERE agent_id = ?').all(AGENT) as Array<{ id: string }>).map(m => m.id));
    for (const l of links) {
      expect(msgIds.has(l.message_id), `${l.summary_id} covers a message that does not exist`).toBe(true);
    }
  });

  it('seedMixed links its summaries too — the other seeder, same property', () => {
    seedMixed([{ depth: 3, tokens: 1_000 }, { depth: 0, tokens: 400 }]);

    const db = mockDb.current!;
    const links = db.prepare(
      'SELECT COUNT(*) AS n FROM summary_messages WHERE summary_id LIKE ?',
    ).get('mix-%') as { n: number };
    expect(links.n).toBe(2);
  });
});

// §6: the defect line itself, and the card for a summary writer that cannot be resolved.
describe('§6 the D3 line and the I3 card', () => {
  // A forced pass whose writer cannot be resolved is a repairable failure: stage named, carded once.
  it('⚠ I3: an unresolvable summary writer is carded once, and named', async () => {
    seedSummaries(8, 0, 6_000);
    // Take away the model's only text capability, so the writer lookup comes back empty.
    mockDb.current!.prepare("UPDATE models SET capabilities = '[\"embedding\"]' WHERE id = ?").run(MODEL_64K);

    const result = await checkAndCompact(AGENT, MODEL_64K, 65_536, { force: true });

    expect(result).toEqual({ leafCreated: 0, tokensReclaimed: 0 });
    expect(calls.length, 'there is nothing to dial').toBe(0);
    expect(compactionFailureReason(AGENT)).toBe('summary_writer_unresolvable');
    const cards = frames.filter(f => f.code === 'COMPACTION_FAILING');
    expect(cards.length, 'the owner is told once').toBe(1);
    expect(cards[0].error).toContain('has no model that can write a memory summary right now');
    expect(cards[0].error).not.toMatch(/Settings/);
    expect(cards[0].retryable).toBe(true);
    expect(defectLines().length, 'and the repair audience gets its line').toBe(1);
    expect(defectLines()[0].meta.stage).toBe('summary_writer_unresolvable');

    __resetBrakesForTests();
    frames.length = 0;
    logLines.length = 0;
    await checkAndCompact(AGENT, MODEL_64K, 65_536);
    expect(frames.filter(f => f.code === 'COMPACTION_FAILING'), 'no pressure, no card').toEqual([]);
    expect(defectLines(), 'and no defect line either').toEqual([]);
  });

  // One card per outage, one defect line per forced pass, and this path never consults the brake.
  it('⚠ F: three forced passes on an unresolvable writer — ONE card, THREE lines, no brake in it', async () => {
    seedSummaries(8, 0, 6_000);
    mockDb.current!.prepare("UPDATE models SET capabilities = '[\"embedding\"]' WHERE id = ?").run(MODEL_64K);

    for (let i = 0; i < 3; i++) {
      const r = await checkAndCompact(AGENT, MODEL_64K, 65_536, { force: true });
      expect(r, `pass ${i + 1} cannot compact`).toEqual({ leafCreated: 0, tokensReclaimed: 0 });
    }

    const cards = frames.filter(f => f.code === 'COMPACTION_FAILING');
    expect(cards.length, 'the owner is told ONCE per outage — the failures map, not the brake').toBe(1);
    expect(defectLines().length, 'and the repair audience gets a line per forced pass').toBe(3);
    for (const l of defectLines()) expect(l.meta.stage).toBe('summary_writer_unresolvable');
  });
});
