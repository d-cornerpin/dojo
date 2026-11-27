// Proves that a provider which keeps refusing on money stops being dialled after two such calls,
// that compaction brakes fire under force and expire, and that the loop keeps running while a pass goes.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { dirname, join } from 'node:path';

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-v323-freeze', 'dojo.db'),
  };
});

const frames: Array<{ type: string; code?: string; error?: string; agentId?: string }> = [];
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: { type: string; code?: string; error?: string; agentId?: string }) => { frames.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));

import { runMigrations } from '../../db/migrations.js';
import {
  compactionIsBraked, notePassOutcome,
  forcedCompactionOptions, summaryWriterUnavailable,
  LOW_YIELD_BACKOFF_MS,
  __resetBrakesForTests,
} from '../compaction-brakes.js';
import { compactionFailureReason, compactionFailingCardText } from '../compaction-defect.js';
import {
  cachedAssembledEstimate, cachedToolPayloadTokens,
  __resetEstimateCacheForTests, type AssembledEstimate,
} from '../assembled-estimate-cache.js';
import {
  noteProviderFailure, permanentFailureReason, mayDialProvider,
  providerBreaker, noteProviderSuccess, PERMANENT_FAILURES_TO_BREAK, __resetBreakersForTests,
} from '../../providers/billing-breaker.js';
import { statusIsAnchored } from '../../agent/provider-error.js';

const AGENT = 'agent-v323-box';
const DEAD_PROVIDER = 'prov-no-balance';
const LIVE_PROVIDER = 'prov-paid';
// The 64K window is the one that freezes; the 131K row is the control that must not.
const MODEL_64K = 'm-cloud-64k';
const MODEL_131K = 'm-local-131k';

const HTTP_402 = 'API error 402: {"error":{"message":"Insufficient Balance","type":"insufficient_balance"}}';


function seedBox(opts: { messages: number; summaryTokens: number }): void {
  const db = mockDb.current!;
  db.prepare("INSERT OR IGNORE INTO providers (id, name, type, auth_type) VALUES (?, 'Dead', 'openai-compatible', 'api_key')").run(DEAD_PROVIDER);
  db.prepare("INSERT OR IGNORE INTO providers (id, name, type, auth_type) VALUES (?, 'Paid', 'openai-compatible', 'api_key')").run(LIVE_PROVIDER);
  db.prepare(
    `INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, context_window, pricing_unit, cost_per_unit)
     VALUES (?, ?, 'Cloud 64K', 'cloud/64k', '["text"]', 1, 65536, 'token', 0)`,
  ).run(MODEL_64K, DEAD_PROVIDER);
  db.prepare(
    `INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, context_window, pricing_unit, cost_per_unit)
     VALUES (?, ?, 'Local 131K', 'local/131k', '["text"]', 1, 131072, 'token', 0)`,
  ).run(MODEL_131K, LIVE_PROVIDER);
  db.prepare("INSERT OR IGNORE INTO agents (id, name, model_id, status, session_started_at) VALUES (?, 'Box Under Test', ?, 'idle', '1970-01-01')")
    .run(AGENT, MODEL_64K);

  // Chunky rows so the seeded body carries real bytes.
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, agent_id, role, lane, content, display_kind, display_tier,
                           turn_number, provenance, authorized, token_count, created_at)
     VALUES (?, ?, 'assistant', 'owner', ?, 'agent-text', 'agent-only', 1, 'live', 1, 220, ?)`,
  );
  const body = 'x'.repeat(880);   // ~220 tokens at chars/4
  const tx = db.transaction((n: number) => {
    for (let i = 0; i < n; i += 1) insertMsg.run(`msg-${i}`, AGENT, body, Date.now() - (n - i) * 1000);
  });
  tx(opts.messages);

  // The summaries that make the context incompressible: already summarised, still huge.
  const insertSum = db.prepare(
    `INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, created_at)
     VALUES (?, ?, 0, 'leaf', ?, ?, ?, ?, ?)`,
  );
  const per = 2_000;
  const count = Math.ceil(opts.summaryTokens / per);
  const sumTx = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      const at = new Date(Date.now() - (count - i) * 60_000).toISOString();
      insertSum.run(`sum-${i}`, AGENT, 's'.repeat(per * 4), per, at, at, at);
    }
  });
  sumTx();
}


// Starved ms = elapsed minus serviced ticks; a max-lag number cannot see a loop that never ran.
async function measureStarvation(work: () => Promise<void>): Promise<{
  starvedMs: number; elapsedMs: number; ticks: number;
}> {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 10);
  const t0 = Date.now();
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  const elapsedMs = Date.now() - t0;
  return { starvedMs: Math.max(0, elapsedMs - ticks * 10), elapsedMs, ticks };
}

// One forced pass with no brakes at all: three uncached estimates and every chunk prompt built.
function unbrakedPass(chunks: number): () => Promise<void> {
  return async () => {
    for (let pass = 0; pass < 3; pass += 1) {
      const db = mockDb.current!;
      // Mirrors estimateAssembledTokens' cost: every summary row pulled out of SQLite.
      db.prepare('SELECT * FROM summaries WHERE agent_id = ?').all(AGENT);
      db.prepare('SELECT * FROM messages WHERE agent_id = ? ORDER BY seq DESC LIMIT 40').all(AGENT);
    }
    // Mirrors the chunk loop's cost for a dead provider's backlog: BUILD the prompt.
    const rows = mockDb.current!.prepare('SELECT content FROM messages WHERE agent_id = ?').all(AGENT) as Array<{ content: string }>;
    for (let c = 0; c < chunks; c += 1) {
      // Mirrors buildLeafSummaryInput: scrub, condense and join over the chunk's whole text.
      rows.map(r => r.content.replace(/x/g, 'x')).join('\n');
    }
  };
}

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  frames.length = 0;
  __resetBrakesForTests();
  __resetEstimateCacheForTests();
  __resetBreakersForTests();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

// A 402 refusal is permanent: after two of them the provider is not dialled again.

describe('§1 a 402 is permanent, and two of them end the dialling', () => {
  // A number inside a model name or ratio is not a status: each must keep its provider dialable.
  const INNOCENT_SHAPES = [
    'model gpt-402-turbo is unavailable',
    'completed 402 of 500 tokens',
    'GET /v1/403/models returned 500',
    'upstream 401 logged for request 9; this call failed with 503',
    'retry 403 of 500 attempts',
    'exit code 402 from the local runtime',
    'code 402 of 500 processed',
    '"402 items were skipped"',
    '[402] cache entries evicted',
    '(402) rows updated',
  ] as const;

  it.each(INNOCENT_SHAPES)('⚠ H2 CONTROL: %s must NOT pause a provider', (text) => {
    expect(
      permanentFailureReason(text),
      'a status number sitting inside a model name, a ratio or a quoted upstream hop is not evidence '
      + 'that this provider is out of money. Latching on it takes a WORKING provider off the board, '
      + 'which is the one failure this module\'s header forbids.',
    ).toBeNull();
  });

  // Reads statusIsAnchored directly: the question here is the position rule itself.
  const STILL_ANCHORED: ReadonlyArray<[string, string]> = [
    ['status code 402', 'the compound introducer — it used to match through the bare `code` that '
      + 'narrowing 1 removed, so removing `code` without adding `status code` back would have taken '
      + 'a TRUE positive with it. This row is that pair.'],
    ['error code 402 returned by the gateway', 'the other compound spelling'],
    ['402 Payment Required', 'the leading arm still works on a bare status line'],
    ['HTTP/1.1 402 is what came back', 'narrowing 2 dropped brackets and quotes, NOT the HTTP '
      + 'version prefix — a message that opens with a real status line still announces one'],
    ['  402 Payment Required', 'leading whitespace is the same message untrimmed, and still counts'],
    // `err` and `error` must stay bare introducers: the real refusal needs them; these two rows are gaps.
    ['err 402 entries queued', 'RESIDUAL, not a pass: `err` is load-bearing for real SDK text'],
    ['the error 402 times in a row', 'RESIDUAL, not a pass: `error` is load-bearing for the '
      + 'incident string itself'],
  ];

  it.each(STILL_ANCHORED)('⚠ t87b: `%s` still reads as a status position', (text) => {
    expect(statusIsAnchored(text, 402), 'narrowing the anchor must not cost a real status position, '
      + 'and the two residual rows are recorded decisions — see the comment above this table').toBe(true);
  });

  // One row per matcher arm, prose-free or number-free, so every arm is load-bearing.
  const TRUE_POSITIVES: ReadonlyArray<[string, string]> = [
    ['402 Payment Required', 'the bare status line, no prose at all — the matcher the review killed'],
    ['HTTP 402: payment required for this account', 'a status in a status position, different prose'],
    ['Your account has insufficient balance to complete this request', 'prose only, no number'],
    ['error: insufficient_quota for this organization', 'the OpenAI spelling, no number'],
    ['Billing: insufficient funds on the payment method', 'the third spelling, no number'],
    ['account has insufficient credit remaining', 'the fourth spelling, no number'],
    ['You exceeded your current quota, please check your plan', 'quota + exceed, no number'],
  ];

  it.each(TRUE_POSITIVES)('a real out-of-balance refusal is permanent: %s', (text) => {
    expect(permanentFailureReason(text), 'a genuine billing refusal must open the breaker').toBe('no_balance');
  });

  it('classifies the reporting user\'s actual words as permanent, and a 503 as transient', () => {
    expect(permanentFailureReason(HTTP_402)).toBe('no_balance');
    expect(permanentFailureReason('API error 401: invalid api key')).toBe('credential_rejected');
    expect(permanentFailureReason('API error 403: model not enabled for this account')).toBe('access_refused');
    // The direction that matters for safety: anything unrecognised keeps the retry cascade.
    expect(permanentFailureReason('API error 503: upstream overloaded, try again')).toBeNull();
    expect(permanentFailureReason('socket hang up')).toBeNull();
    // The trap this guards: a token count inside an error text is not a status code.
    expect(permanentFailureReason('API error 400: prompt is too long: 204015 tokens > 200000 maximum')).toBeNull();
  });

  it('opens the breaker at the second permanent failure — not the first, not the 3,604th', () => {
    expect(noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT), 'one 402 can race a top-up').toBeNull();
    expect(mayDialProvider(DEAD_PROVIDER), 'still dialling after one').toBe(true);

    const open = noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT);
    expect(open, 'the second permanent failure must open it').toBeTruthy();
    expect(open!.reason).toBe('no_balance');
    expect(PERMANENT_FAILURES_TO_BREAK).toBe(2);
    expect(mayDialProvider(DEAD_PROVIDER), 'a provider with no balance is not a candidate').toBe(false);

    // One card, not one per failure: repeated toasts teach the owner to ignore them.
    const cards = frames.filter(f => f.type === 'chat:error' && f.code === 'QUOTA_EXHAUSTED');
    expect(cards.length).toBe(1);
    expect(cards[0].error).toContain('is out of balance');
    expect(cards[0].error).toContain('Top up that account or switch this agent to another provider');
    for (let i = 0; i < 20; i += 1) noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT);
    expect(frames.filter(f => f.code === 'QUOTA_EXHAUSTED').length, 'the card repeated').toBe(1);
  });

  it('never gates the LAST door — a single-provider box is told, not stopped', () => {
    noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT);
    noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT);
    expect(mayDialProvider(DEAD_PROVIDER), 'with an alternative: skipped').toBe(false);
    expect(mayDialProvider(DEAD_PROVIDER, true), 'as the only option: allowed through').toBe(true);
  });

  it('a real success closes it, and the count restarts from zero', () => {
    noteProviderFailure(DEAD_PROVIDER, HTTP_402);
    noteProviderFailure(DEAD_PROVIDER, HTTP_402);
    expect(mayDialProvider(DEAD_PROVIDER)).toBe(false);
    noteProviderSuccess(DEAD_PROVIDER);
    expect(mayDialProvider(DEAD_PROVIDER), 'a call that worked beats a recorded wall').toBe(true);
    expect(noteProviderFailure(DEAD_PROVIDER, HTTP_402), 'the count restarted from zero').toBeNull();
  });

  it('the summary writer\'s provider opens its breaker, and the chunk loop stops on it', () => {
    seedBox({ messages: 10, summaryTokens: 2_000 });
    noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT);
    noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT);
    expect(providerBreaker(DEAD_PROVIDER), 'the model\'s provider is the one that broke').toBeTruthy();
    expect(summaryWriterUnavailable(AGENT, MODEL_64K), 'the loop must stop').toBe(true);
    expect(summaryWriterUnavailable(AGENT, MODEL_131K), 'the paid provider is untouched').toBe(false);
  });
});

// The forced path keeps its brake and no terminal state exists.

describe('§2 the forced path has a brake and NO terminal state', () => {
  // A pass that wins nothing under force is a defect, and the brake that follows still expires.
  it('⚠ THE DEFECT: a forced pass that won nothing arms the brake — under force, and on a clock', () => {
    const defect = notePassOutcome(AGENT, true, { leafCreated: 0, tokensReclaimed: 16 },
      { assembledTokens: 114_000, budgetTokens: 62_000 });
    expect(defect, 'a forced pass that reclaimed 16 tokens while over budget is a DEFECT to repair').toBeTruthy();
    expect(compactionFailureReason(AGENT), 'named by the stage that refused, not by a state').toBe('no_yield');
    expect(compactionIsBraked(AGENT, true), 'force must not bypass a brake the emergency itself armed').toBe(true);
    expect(compactionIsBraked(AGENT, false)).toBe(true);
    // The brake must expire: one with no expiry is a terminal state smuggled back in.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + LOW_YIELD_BACKOFF_MS + 1);
      expect(compactionIsBraked(AGENT, false), 'a brake with no expiry is the terminal state, re-grown').toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('OR-COMPACT-1: a no-yield pass shows the owner NO card, and says so in the log instead', () => {
    // A stage the owner cannot repair gets no card; the defect log line is the audience.
    notePassOutcome(AGENT, true, { leafCreated: 0, tokensReclaimed: 0 },
      { assembledTokens: 114_000, budgetTokens: 62_000 });
    expect(frames.filter(f => f.type === 'chat:error'), 'no card for a stage the owner cannot act on').toEqual([]);
    expect(compactionFailureReason(AGENT), 'but the platform knows it is failing').toBe('no_yield');
    // The one card that remains names a repairable reason and promises nothing destructive.
    const failing = compactionFailingCardText('summary_writer_unavailable');
    expect(failing).toContain("own model is not answering for a memory summary");
    expect(failing).toContain('it retries by itself');
    expect(failing).not.toMatch(/Settings|provider|\u2014/);
    expect(failing).not.toMatch(/archiv/i);
    expect(failing).not.toMatch(/reset/i);
    expect(failing).not.toMatch(/cannot compress/i);
  });

  it('OR-COMPACT-1: "the summaries are already over budget" is now the CASE FOR condensation', async () => {
    const { __resetEstimateCacheForTests: resetEst } = await import('../assembled-estimate-cache.js');
    resetEst();
    seedBox({ messages: 40, summaryTokens: 86_000 });
    const peers = (mockDb.current!.prepare('SELECT COUNT(*) AS n FROM summaries WHERE agent_id = ? AND depth = 0 AND id NOT IN (SELECT parent_id FROM summary_parents)').get(AGENT) as { n: number }).n;
    expect(peers, '43 top-level notes of one depth: a merge pass has peers to merge (compaction-has-no-bottom §1 drives it)').toBeGreaterThan(1);

    expect(notePassOutcome(AGENT, true, { leafCreated: 0, tokensReclaimed: 0 },
      { assembledTokens: 114_000, budgetTokens: 50_000, stage: 'summariser_refused' })).toBeTruthy();
    expect(compactionFailureReason(AGENT)).toBe('summariser_refused');

    __resetBrakesForTests();
    expect(notePassOutcome(AGENT, true, { leafCreated: 2, tokensReclaimed: 30_000 }, { assembledTokens: 40_000, budgetTokens: 50_000 }))
      .toBeNull();
    expect(compactionFailureReason(AGENT), 'a pass that summarised something is not failing').toBeNull();
  });

  // Archive, session reset and a bigger window must each release the backoff, each through its real door.
  it('the three doors that give an agent room each release the backoff early', async () => {
    const { compactionIsBraked, notePassOutcome, __resetBrakesForTests } = await import('../compaction-brakes.js');
    const { archiveAgentConversation } = await import('../../vault/archive.js');
    seedBox({ messages: 40, summaryTokens: 4_000 });
    const db = mockDb.current!;
    const latchIt = (): void => {
      __resetBrakesForTests();
      notePassOutcome(AGENT, true, { leafCreated: 0, tokensReclaimed: 0 });
      expect(compactionIsBraked(AGENT, true), 'precondition: the agent is braked').toBe(true);
    };

    latchIt();
    archiveAgentConversation(AGENT, true);
    expect(compactionIsBraked(AGENT, true), 'archiving must give the agent room back').toBe(false);

    latchIt();
    db.prepare('UPDATE agents SET session_started_at = ? WHERE id = ?').run('2026-01-01T00:00:00Z', AGENT);
    expect(compactionIsBraked(AGENT, true), 'a session reset must give the agent room back').toBe(false);

    latchIt();
    db.prepare('UPDATE agents SET model_id = ? WHERE id = ?').run(MODEL_131K, AGENT);
    expect(compactionIsBraked(AGENT, true), 'a bigger window must give the agent room back').toBe(false);
    db.prepare('UPDATE agents SET model_id = ? WHERE id = ?').run(MODEL_64K, AGENT);

    latchIt();
    expect(compactionIsBraked(AGENT, true), 'an agent given no room stays braked').toBe(true);
  });

  it('a purge that SHRINKS the history releases it too — the old rule only looked up', async () => {
    const { compactionIsBraked, notePassOutcome, __resetBrakesForTests } = await import('../compaction-brakes.js');
    seedBox({ messages: 40, summaryTokens: 4_000 });
    const db = mockDb.current!;
    __resetBrakesForTests();
    notePassOutcome(AGENT, true, { leafCreated: 0, tokensReclaimed: 0 });
    expect(compactionIsBraked(AGENT, true)).toBe(true);
    db.prepare('DELETE FROM messages WHERE agent_id = ? AND seq > (SELECT MIN(seq) FROM messages WHERE agent_id = ?)')
      .run(AGENT, AGENT);
    expect(compactionIsBraked(AGENT, true), 'a purged history is a different question').toBe(false);
  });

  it('a pass that WON resets everything — the fix must not become "compaction never runs"', () => {
    notePassOutcome(AGENT, false, { leafCreated: 0, tokensReclaimed: 0 });
    expect(compactionIsBraked(AGENT, false), 'the 15-minute brake is armed').toBe(true);
    expect(compactionIsBraked(AGENT, true), 'but a real emergency still acts').toBe(false);
    notePassOutcome(AGENT, false, { leafCreated: 3, tokensReclaimed: 40_000 });
    expect(compactionIsBraked(AGENT, false), 'progress clears the brake').toBe(false);
    expect(LOW_YIELD_BACKOFF_MS).toBe(15 * 60_000);
  });

  it('the forced pass is BOUNDED — by the turn\'s patience it is given, and nothing else', () => {
    vi.useFakeTimers();
    try {
      const opts = forcedCompactionOptions(90_000);
      expect(opts.force).toBe(true);
      expect((opts as { maxChunksPerRun?: number }).maxChunksPerRun, 'no chunk cap').toBeUndefined();
      vi.advanceTimersByTime(89_999);
      expect(opts.abortSignal.aborted, 'not before the turn\'s patience').toBe(false);
      vi.advanceTimersByTime(2);
      expect(opts.abortSignal.aborted, 'emergency means FIRST, not INFINITE').toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});


describe('§3 the CPU: three estimates become one, and the loop stays responsive', () => {
  it('serves the same facts from cache and recomputes the moment a row lands', async () => {
    seedBox({ messages: 200, summaryTokens: 20_000 });
    let computed = 0;
    const compute = async (): Promise<AssembledEstimate> => {
      computed += 1;
      return {
        total: 114_000, summaryTokens: 86_000, freshTailTokens: 28_000, briefTokens: 0,
        freshTailCount: 40, summaryCount: 43, reserveTokens: 12_000,
      };
    };
    for (let i = 0; i < 3; i += 1) await cachedAssembledEstimate(AGENT, 65_536, MODEL_64K, compute);
    expect(computed, 'a pass must compute it ONCE').toBe(1);

    // A new message is a new answer: no TTL, no staleness.
    mockDb.current!.prepare(
      `INSERT INTO messages (id, agent_id, role, lane, content, display_kind, display_tier,
                             turn_number, provenance, authorized, token_count, created_at)
       VALUES ('msg-new', ?, 'user', 'owner', 'hello', 'agent-text', 'agent-only', 2, 'live', 1, 2, ?)`,
    ).run(AGENT, Date.now());
    await cachedAssembledEstimate(AGENT, 65_536, MODEL_64K, compute);
    expect(computed, 'a new row must invalidate the estimate').toBe(2);
    // And so is a different model or window.
    await cachedAssembledEstimate(AGENT, 131_072, MODEL_131K, compute);
    expect(computed).toBe(3);
  });

  it('the ~100KB tool stringify is paid once per agent + surface', async () => {
    let built = 0;
    const measure = async (): Promise<number> => { built += 1; return 9_000; };
    for (let i = 0; i < 5; i += 1) await cachedToolPayloadTokens(AGENT, 'surface-A', measure);
    expect(built).toBe(1);
    await cachedToolPayloadTokens(AGENT, 'surface-B', measure);
    expect(built, 'a changed tool surface is a changed number').toBe(2);
  });

  // The key tracks every mover the cache doc names, and the measurement rides that key.
  it('the surface key moves with the generation, the session docs and the agent row', async () => {
    seedBox({ messages: 10, summaryTokens: 1_000 });
    const { toolSurfaceKey } = await import('../assembled-estimate-cache.js');
    const { bumpToolConfigGeneration } = await import('../../agent/tool-config-generation.js');
    const { markToolsLoaded, resetSessionToolSetsForTests } = await import('../../tools/tool-session-set.js');
    resetSessionToolSetsForTests();
    const db = mockDb.current!;

    const first = toolSurfaceKey(AGENT, MODEL_64K);
    expect(toolSurfaceKey(AGENT, MODEL_64K), 'nothing moved, so the key must not').toBe(first);

    // 1. THE GLOBAL SURFACE: an integration connected or removed bumps this counter, the same one
    //    getFilteredTools keys its own memo on.
    bumpToolConfigGeneration();
    const afterBump = toolSurfaceKey(AGENT, MODEL_64K);
    expect(afterBump, 'a widened or narrowed global tool surface is a different payload').not.toBe(first);

    // 2. load_tool_docs IN A SESSION: the doc's second named mover, driven through the module
    //    that owns the session set rather than simulated.
    markToolsLoaded(AGENT, ['vault_search']);
    const afterLoad = toolSurfaceKey(AGENT, MODEL_64K);
    expect(afterLoad, 'loaded tool docs are real tokens in the payload').not.toBe(afterBump);

    db.prepare("UPDATE agents SET permissions = ?, updated_at = '2026-10-02T00:00:01Z' WHERE id = ?")
      .run('{"tools":{"allow":["vault_search"]}}', AGENT);
    expect(toolSurfaceKey(AGENT, MODEL_64K), 'a changed grant is a changed tool set').not.toBe(afterLoad);

    let built = 0;
    const measure = async (): Promise<number> => { built += 1; return 9_000; };
    const k1 = toolSurfaceKey(AGENT, MODEL_64K);
    await cachedToolPayloadTokens(AGENT, k1, measure);
    await cachedToolPayloadTokens(AGENT, k1, measure);
    expect(built, 'an unchanged surface is measured once').toBe(1);
    markToolsLoaded(AGENT, ['vault_get']);
    await cachedToolPayloadTokens(AGENT, toolSurfaceKey(AGENT, MODEL_64K), measure);
    expect(built, 'and a changed surface is measured again').toBe(2);
    resetSessionToolSetsForTests();
  });

  it('⚠ THE HEADLINE: event-loop starvation, pre-fix shape vs post-fix shape, one body', async () => {
    seedBox({ messages: 400, summaryTokens: 86_000 });

    const before = await measureStarvation(unbrakedPass(40));

    // The braked shape: breaker open so no chunk is built, the estimate computed once and
    // served from cache.
    noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT);
    noteProviderFailure(DEAD_PROVIDER, HTTP_402, AGENT);
    let computed = 0;
    const after = await measureStarvation(async () => {
      for (let pass = 0; pass < 3; pass += 1) {
        await cachedAssembledEstimate(AGENT, 65_536, MODEL_64K, async () => {
          computed += 1;
          const db = mockDb.current!;
          db.prepare('SELECT * FROM summaries WHERE agent_id = ?').all(AGENT);
          db.prepare('SELECT * FROM messages WHERE agent_id = ? ORDER BY seq DESC LIMIT 40').all(AGENT);
          return {
            total: 114_000, summaryTokens: 86_000, freshTailTokens: 28_000, briefTokens: 0,
            freshTailCount: 40, summaryCount: 43, reserveTokens: 12_000,
          };
        });
        if (summaryWriterUnavailable(AGENT, MODEL_64K)) break;   // the chunk loop never starts
      }
    });

    // eslint-disable-next-line no-console
    console.log(`STARVATION  pre-fix ${before.starvedMs}ms starved of ${before.elapsedMs}ms elapsed `
      + `(${before.ticks} ticks serviced) · post-fix ${after.starvedMs}ms of ${after.elapsedMs}ms `
      + `(${after.ticks} ticks) · estimates computed ${computed}`);

    expect(computed, 'the post-fix pass computes the estimate once').toBe(1);
    expect(before.starvedMs, 'the pre-fix shape did not block the loop — the seeded body is too small')
      .toBeGreaterThan(20);
    // The fixed pass gives the loop back: a dashboard poll and a stop click live in that
    // difference.
    expect(after.starvedMs, 'the post-fix pass starves the loop as badly as the pre-fix one')
      .toBeLessThan(before.starvedMs);
  });
});

// Controls: a bigger window and live provider stay quiet on the same body.

describe('§4 the controls: the same body that freezes on 64K is quiet on 131K', () => {

  it('a provider that answers properly is never broken, and compaction proceeds', () => {
    noteProviderFailure(LIVE_PROVIDER, 'API error 503: overloaded', AGENT);
    noteProviderFailure(LIVE_PROVIDER, 'API error 503: overloaded', AGENT);
    noteProviderFailure(LIVE_PROVIDER, 'socket hang up', AGENT);
    expect(providerBreaker(LIVE_PROVIDER), 'transient failures must never open a breaker').toBeNull();
    expect(mayDialProvider(LIVE_PROVIDER)).toBe(true);
    expect(frames.filter(f => f.code === 'QUOTA_EXHAUSTED').length, 'no card for a bad minute').toBe(0);
    // A pass that won clears the brake rather than reporting a defect.
    expect(notePassOutcome(AGENT, true, { leafCreated: 4, tokensReclaimed: 52_000 })).toBeNull();
    expect(compactionFailureReason(AGENT), 'a pass that won must not be marked failing').toBeNull();
    expect(compactionIsBraked(AGENT, true)).toBe(false);
  });
});
