// ════════════════════════════════════════════════════════════════════════════════════════
// t140 round 3 — THE OUT-OF-VIEW FOLD WHEN THE SUMMARY WRITER FAILS (re-review 2 §2, R-V333-10).
//
// The engine's assembly door (`out-of-view.ts`'s `assembleWithNothingOutOfViewUnsummarised`)
// summarises the rows its assembly took out of the view before the turn is dialed. Round 2 made
// that exact; this file is what happens when the model writing the summary does not answer:
//
//   · the door is bounded by the turn's patience (round 5: the dialed model's own declared
//     first-chunk patience — no clock or chunk cap of the door's own) and honours Stop;
//   · a writer that times out (its own transport's patience ran out) or answers 402 is passed over for the
//     next eligible one, and no turn waits on it again until it has answered (the background keeps trying it);
//   · a span the writer answers empty goes to the next writer, and the writer itself is not passed over;
//   · if every writer fails, each out-of-view row is still REPRESENTED: a deterministic,
//     labelled placeholder note (no model, no outside text verbatim) covers exactly those rows,
//     and a real summary replaces it once a writer answers;
//   · the owner gets ONE card per incident, not per turn, and the 15-minute brake never blocks
//     this fold or the replacement;
//   · round 5: a backlog is folded as far as the turn's patience goes — the rest is placeholders,
//     replaced in the background.
//
// THE COUNTER is the reviewer's, tightened as asked: after the door, a row is LOST unless its own
// marker is in the dialed view OR a summary covering it is itself in the dialed view.
// THE DOORS: the real assembler, the real door, a migrated DB; only the model is scripted, per
// writer, by mode.
// ════════════════════════════════════════════════════════════════════════════════════════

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
const owner = vi.hoisted(() => ({ cards: [] as Array<{ type?: string; code?: string; error?: string }> }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: { type?: string; code?: string }) => { owner.cards.push(e); } }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
// t268 round 5: the fallback here is the Dojo's small writer; whether it fits the box's memory is not this file's question.
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));

type Mode = 'ok' | 'hang' | 'empty' | '402';
const writers = vi.hoisted(() => ({
  mode: {} as Record<string, string>,
  calls: [] as string[],
  windowNow: 32_000,
  written: 0,
  /** Hung calls, so a clause's teardown can end them the way the transport watchdog would. */
  hung: [] as Array<() => void>,
  /** Round 5: a 'hang' writer is ended the way its transport ends it — after its own provider's
   *  patience — not by any clock of the fold's. Short here so the clauses run quickly. */
  transportMs: 300,
  /** Every writer answers 'empty' for a call whose input carries this text (a span's own row marker). */
  emptyFor: '',
}));
vi.mock('../../agent/model.js', async () => {
  return {
    callModel: async (p: { modelId: string; abortSignal?: AbortSignal; messages?: Array<{ content: string }> }) => {
      writers.calls.push(p.modelId);
      const mode = (writers.emptyFor !== '' && (p.messages?.[0]?.content ?? '').includes(writers.emptyFor))
        ? 'empty' : writers.mode[p.modelId] ?? 'ok';
      if (mode === 'hang') {
        return new Promise((_resolve, reject) => {
          const fail = () => { clearTimeout(watchdog); reject(new Error('The operation was aborted.')); };
          // The transport's watchdog: no data within the provider's patience ends the call.
          const watchdog = setTimeout(() => reject(new Error('model first-chunk timeout: no data from provider for too long')), writers.transportMs);
          writers.hung.push(fail);
          if (p.abortSignal?.aborted) fail();
          p.abortSignal?.addEventListener('abort', fail, { once: true });
        });
      }
      if (mode.startsWith('slow:')) {
        // A writer that WORKS, but takes this long: answers unless it is cut first.
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, Number(mode.slice(5)));
          const fail = () => { clearTimeout(t); reject(new Error('The operation was aborted.')); };
          writers.hung.push(fail);
          if (p.abortSignal?.aborted) fail();
          p.abortSignal?.addEventListener('abort', fail, { once: true });
        });
        writers.written++;
        return { content: `Summary number ${writers.written}: the crew counted the depot and filed the manifests.`, toolCalls: [], usage: {} };
      }
      if (mode === 'empty') return { content: '', toolCalls: [], usage: {} };
      if (mode === '402') {
        throw Object.assign(new Error('OpenAI call failed: 402 Payment Required'), {
          provider: classifyProviderError({ status: 402, message: '402 Payment Required' }),
        });
      }
      writers.written++;
      return { content: `Summary number ${writers.written}: the crew counted the depot and filed the manifests.`, toolCalls: [], usage: {} };
    },
    getContextWindow: () => writers.windowNow,
    getModelOutputCap: () => 4096,
    getProviderCeilingTokens: () => null,
  };
});

import * as compaction from '../compaction.js';
import * as door_ from '../out-of-view.js';
import { __resetSummaryWriterHealthForTests, clearOn, markWaiting, spanKeyOf } from '../writer.js';
import { assembleContext } from '../assembler.js';
import { insertMessage } from '../message-store.js';
import { __resetBrakesForTests, notePassOutcome } from '../compaction-brakes.js';
import { __resetBreakersForTests } from '../../providers/billing-breaker.js';
import { withLock } from '../../db/with-lock.js';
import { runMigrations } from '../../db/migrations.js';
import { STANDARD_WRITER_MODEL } from '../../services/local-standard.js';
import { classifyProviderError } from '../../agent/provider-error.js';
import { replaceUncondensedPlaceholders } from '../out-of-view.js';
import * as coldImport1 from '../out-of-view.js';
import { createLeafSummary, getSummarySourceMessages } from '../dag.js';
import { getArchiveHighWaterMark } from '../../vault/archive.js';
import { recordPermanentFailure } from '../../providers/billing-breaker.js';
import * as coldImport2 from '../writer.js';

const AGENT = 'agent-t140-writer-down';
/** The agent's own model — the first summary writer (no Settings choice is configured). */
const OWN = 'model-t140-own';
/** t268 round 5 (edited): the one fallback after the agent's own model is the Dojo's small local writer, so CHEAP is
 *  that writer. NEXT is an enabled cloud model nobody chose for summaries: nothing ever sends it a summary. */
const CHEAP = 'model-t140-cheap';
const NEXT = 'model-t140-next';
const db = (): Database.Database => mockDb.current!;

/** Round 5: the door has no bounds of its own to shorten; a clause that needs the turn's patience to
 *  run out drives it on a fake clock (`onTheClock`). */
const realTurn = (): Promise<void> => new Promise((r) => setImmediate(r));
async function onTheClock<T>(p: Promise<T>, maxMs = 900_000): Promise<T> {
  let done = false;
  let value: T | undefined;
  let error: unknown;
  p.then((v) => { done = true; value = v; }, (e) => { done = true; error = e; });
  for (let t = 0; t < maxMs && !done; t += 1_000) {
    for (let i = 0; i < 20; i++) await realTurn();
    await vi.advanceTimersByTimeAsync(1_000);
  }
  if (!done) throw new Error('never settled on the clock');
  if (error) throw error;
  return value as T;
}

const LARGE = 'Manifest line: crate, bay, weight, seal number, inspector initials, remarks. '.repeat(620);

let turnNo = 0;
function appendTurn(large: boolean, bodyRepeat = 1): void {
  turnNo++;
  insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `[u${turnNo}] Which bay is the next crate for? ${'Please check the seal. '.repeat(bodyRepeat)}`, turnNumber: turnNo });
  insertMessage({
    agentId: AGENT, role: 'assistant', lane: 'owner', turnNumber: turnNo,
    content: `[a${turnNo}] ${large ? LARGE : `Bay four, beside the ramp; the seal is intact. ${'The weight is on the sheet. '.repeat(bodyRepeat)}`}`,
  });
}

function seed(): void {
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-own','Own','openai-compatible','api_key','http://localhost:11434/v1')").run();
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-cheap','Cheap','ollama','none','http://127.0.0.1:11435')").run();
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-next','Next','openai-compatible','api_key','http://localhost:11436/v1')").run();
  const model = db().prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
     VALUES (?, ?, ?, ?, 32000, 4096, '["text","tools"]', 1, ?, ?)`,
  );
  model.run(OWN, 'p-own', 'own', 'Own', 3, 15);
  model.run(CHEAP, 'p-cheap', STANDARD_WRITER_MODEL.tag, 'Cheap', 0.1, 0.4);
  model.run(NEXT, 'p-next', 'next', 'Next', 0.2, 0.8);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Depot Reader', 'idle', ?, '{}')").run(AGENT, OWN);
}

/** Fourteen ordinary turns, then a ~12K row: at 32K the assembly cuts ~29 rows out of view. */
function seedACut(): void {
  for (let t = 1; t <= 14; t++) appendTurn(false);
  appendTurn(true);
}

function door(stop?: AbortSignal): ReturnType<typeof assembleContext> {
  const p = (door_.assembleWithNothingOutOfViewUnsummarised as unknown as (
    a: string, w: number, f: () => ReturnType<typeof assembleContext>, o?: { abortSignal?: AbortSignal },
  ) => ReturnType<typeof assembleContext>)(AGENT, writers.windowNow, () => assembleContext(AGENT, OWN), { abortSignal: stop });
  // A door that outlives its clause (a hang the clause timed out on) must not surface later as an
  // unhandled rejection: this worker loads a module that turns one into a process abort.
  p.catch(() => undefined);
  return p;
}

/** Rows neither in the dialed view nor covered by a summary that is itself in the dialed view. */
function lostRows(view: string): string[] {
  const rows = db().prepare('SELECT id, content FROM messages WHERE agent_id = ?').all(AGENT) as Array<{ id: string; content: string }>;
  const cover = db().prepare('SELECT s.content AS content FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id WHERE sm.message_id = ?');
  const lost: string[] = [];
  for (const r of rows) {
    const marker = /\[(u|a)\d+\]/.exec(r.content)?.[0];
    if (!marker || view.includes(marker)) continue;
    const covers = cover.all(r.id) as Array<{ content: string }>;
    if (!covers.some((c) => view.includes(c.content.slice(0, 60)))) lost.push(marker);
  }
  return lost;
}

const placeholders = (): Array<{ id: string; content: string }> =>
  db().prepare("SELECT id, content FROM summaries WHERE agent_id = ? AND kind = 'uncondensed'").all(AGENT) as Array<{ id: string; content: string }>;
const failingCards = (): number => owner.cards.filter((c) => c.code === 'COMPACTION_FAILING').length;

beforeEach(() => {
  turnNo = 0;
  writers.mode = {};
  writers.emptyFor = '';
  writers.calls = [];
  writers.windowNow = 32_000;
  writers.written = 0;
  owner.cards.length = 0;
  __resetBrakesForTests();
  __resetBreakersForTests();
  __resetSummaryWriterHealthForTests();
  writers.transportMs = 300;
  mockDb.current = new Database(':memory:');
  runMigrations();
  seed();
});
afterEach(async () => {
  vi.useRealTimers();
  // The transport watchdog's job, done at once: no hung call outlives its clause.
  for (const fail of writers.hung.splice(0)) fail();
  // Nothing may hold this agent's compaction lock into the next clause.
  await Promise.race([withLock(`compact:${AGENT}`, async () => undefined, { ifBusy: 'wait' }), new Promise((r) => setTimeout(r, 3_000))]);
  mockDb.current?.close();
  mockDb.current = null;
});

describe('t140 round 3 — a failing writer is passed over for the next one, within the turn\'s patience', () => {
  for (const mode of ['hang', 'empty', '402'] as Mode[]) {
    it(`the agent's own writer ${mode === 'hang' ? 'times out' : mode === 'empty' ? 'answers empty' : 'answers 402'}: the next writer folds the rows, nothing is lost, the turn returns once the failed writer is over`, async () => {
      seedACut();
      writers.mode[OWN] = mode;
      const started = Date.now();
      const ctx = await door();
      expect(Date.now() - started, 'the door returned after one transport patience at most').toBeLessThan(writers.transportMs + 2_000);
      expect(lostRows(JSON.stringify(ctx.messages)), 'a row out of view with nothing representing it').toEqual([]);
      expect(writers.calls[0]).toBe(OWN);
      expect(writers.calls, 'the next eligible writer was tried').toContain(CHEAP);
      expect(placeholders(), 'a real summary, not a placeholder').toEqual([]);
      expect(failingCards()).toBe(0);
      // …and a writer that FAILED (its own transport gave up, or 402) is not dialled
      // again — by a turn, or (round 6, R-V333-15) by the background — until something changes: a
      // person's new turn earns it another try. No clock decides it.
      if (mode !== 'empty') {
        expect(coldImport2.pickWriter(AGENT, OWN), 'a turn does not wait on it again').not.toBe(OWN);
        expect(coldImport2.pickWriter(AGENT, OWN), 'nor does the background').not.toBe(OWN);
        clearOn({ kind: 'person-spoke', agentId: AGENT });
        expect(coldImport2.pickWriter(AGENT, OWN), 'a person spoke: it is tried again').toBe(OWN);
      } else {
        expect(coldImport2.pickWriter(AGENT, OWN), 'an empty answer is about the span: the writer is not passed over').toBe(OWN);
        expect(coldImport2.waiting('*', OWN)).toBeNull();
      }
    }, 5_000);
  }
});

describe('t140 round 3 — every writer down: the rows are still represented, and the owner is told once', () => {
  it('placeholders cover exactly the cut rows, carry no outside text, and ONE card is raised across three failing turns', async () => {
    writers.mode = { [OWN]: 'hang', [CHEAP]: '402', [NEXT]: 'hang' };
    seedACut();
    for (let extra = 0; extra < 3; extra++) {
      const started = Date.now();
      const ctx = await door();
      expect(Date.now() - started, 'two transport patiences at most (the two writers that hang)').toBeLessThan(2 * writers.transportMs + 2_000);
      expect(lostRows(JSON.stringify(ctx.messages)), `turn ${extra + 1}: a row out of view with nothing representing it`).toEqual([]);
      appendTurn(false);
    }
    const ph = placeholders();
    expect(ph.length).toBeGreaterThan(0);
    for (const p of ph) {
      expect(p.content).toMatch(/\d+ messages? from .+, .*(?:: \d+ from the owner)?\. The originals are kept and searchable\.$/);
      expect(p.content, 'no message body is copied into the note').not.toMatch(/crate|bay|seal|Manifest|\[(u|a)\d+\]/);
    }
    // Exactly the rows the cut took: every placeholder-covered row is out of the live tail.
    const covered = db().prepare(
      "SELECT COUNT(*) AS n FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id WHERE s.agent_id = ? AND s.kind = 'uncondensed'",
    ).get(AGENT) as { n: number };
    expect(covered.n).toBeGreaterThan(0);
    expect(failingCards(), 'one card per incident, not per turn').toBe(1);
  }, 10_000);
});

describe('t140 round 3 — recovery: a real summary replaces the placeholder, and the brake does not stop it', () => {
  it('after every writer failed, a writer answers: the placeholders are replaced by real summaries, even with the 15-minute brake armed', async () => {
    writers.mode = { [OWN]: '402', [CHEAP]: '402', [NEXT]: '402' };
    seedACut();
    await door();
    expect(placeholders().length).toBeGreaterThan(0);
    notePassOutcome(AGENT, false, { leafCreated: 0, tokensReclaimed: 0 });   // the brake a pressure pass would arm
    writers.mode = {};
    // The writers come back; a person's next turn is the change that earns them a retry (round 6).
    clearOn({ kind: 'person-spoke', agentId: AGENT });
    const ph = coldImport1 as unknown as { replaceUncondensedPlaceholders: (a: string) => Promise<number> };
    const replaced = await ph.replaceUncondensedPlaceholders(AGENT);
    expect(replaced).toBeGreaterThan(0);
    expect(placeholders(), 'no placeholder left once a writer answers').toEqual([]);
    const ctx = await assembleContext(AGENT, OWN);
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
  }, 10_000);
});

describe('t140 round 3 — Stop during the fold', () => {
  it('Stop ends the fold at once; the rows are represented; the writer is not blamed; no card', async () => {
    // t277: the clause asks "did Stop cut the call, or did the call run out its own patience?" - a
    // difference of 50 ms against `transportMs`. With the patience at 300 ms the margin was 250 ms of
    // wall clock, which any starved process loses (measured 329-799 ms on a loaded machine) while Stop
    // had worked. The fixture's patience is raised to 3 s so scheduling noise cannot reach it; Stop
    // working still returns in tens of milliseconds, and Stop NOT working waits the whole 3 s and fails
    // the assertion (still inside the clause's unchanged 5 s budget).
    writers.transportMs = 3_000;
    writers.mode[OWN] = 'hang';
    seedACut();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const started = Date.now();
    const ctx = await door(stop.signal);
    expect(Date.now() - started, 'Stop ended the fold before the writer\'s own transport would have').toBeLessThan(writers.transportMs);
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(failingCards()).toBe(0);
    expect(coldImport2.pickWriter(AGENT, OWN), 'a stopped call is not a failed writer').toBe(OWN);
  }, 5_000);
});

// Field fix Y (owner ruling 2026-11-03, "gradually, in the background") re-aimed this clause again: a backlog is
// never folded inside the owner's turn. Its rows are represented by notes at once; the background folds them all.
describe('t140 round 3 (re-aimed field fix Y) — a backlog is folded in the background, not in the turn', () => {
  it('300 unsummarised turns, then the window drops to 32K: the turn dials no summary and loses nothing; the background then summarises every chunk', async () => {
    writers.windowNow = 200_000;
    for (let t = 1; t <= 300; t++) appendTurn(false, 60);   // ~600 rows, many leaf chunks
    writers.windowNow = 32_000;
    const ctx = await door();
    expect(writers.calls, 'the turn dials no summary for a backlog').toEqual([]);
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(failingCards(), 'a catch-up is not a failure').toBe(0);
    await replaceUncondensedPlaceholders(AGENT);
    expect(writers.calls.length, 'as much as is leaving — round 3 capped this at two').toBeGreaterThan(2);
    expect(placeholders(), 'nothing left to a note while the writer answers').toEqual([]);
  }, 20_000);
});

describe('t140 round 3 — the brake and a busy lock', () => {
  it('the 15-minute brake does not block the out-of-view fold', async () => {
    seedACut();
    notePassOutcome(AGENT, false, { leafCreated: 0, tokensReclaimed: 0 });
    const ctx = await door();
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(writers.calls.length, 'the fold ran despite the brake').toBeGreaterThan(0);
    expect(placeholders()).toEqual([]);
  }, 5_000);

  // Round 6 (final review I2, R-V333-15) re-aimed this clause: a turn never waits on another
  // compaction's lock, even briefly. The rows are labelled now and folded after.
  it('a compaction holding the lock is NOT waited for: the rows are labelled now, and get their real summary after', async () => {
    seedACut();
    let release!: () => void;
    const held = withLock(`compact:${AGENT}`, () => new Promise<void>((r) => { release = r; }), { ifBusy: 'wait' });
    const ctx = await door();
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(placeholders().length, 'labelled, not waited for').toBeGreaterThan(0);
    release();
    await held;
    await replaceUncondensedPlaceholders(AGENT);
    expect(placeholders(), 'the fold happened after').toEqual([]);
  }, 5_000);
});

// ════════════════════════════════════════════════════════════════════════════════════════
// ROUND 4 (re-review 3: F1–F4, card noise, ruling R-V333-12).
// ════════════════════════════════════════════════════════════════════════════════════════
const coverCounts = (): number[] => (db().prepare(
  `SELECT COUNT(*) AS n FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id
    WHERE s.agent_id = ? GROUP BY sm.message_id HAVING n > 1`,
).all(AGENT) as Array<{ n: number }>).map((r) => r.n);
const placeholderCoveredSeqs = (): number[] => (db().prepare(
  `SELECT m.seq AS seq FROM messages m JOIN summary_messages sm ON sm.message_id = m.id JOIN summaries s ON s.id = sm.summary_id
    WHERE s.agent_id = ? AND s.kind = 'uncondensed'`,
).all(AGENT) as Array<{ seq: number }>).map((r) => r.seq);
const coolAll = async (...ids: string[]) => {
  const h = coldImport2;
  for (const id of ids) h.markWaiting(AGENT, id, '', 'not-answering');
};

describe('t140 round 4 — F1: never two notes for one row', () => {
  it('a background fold that lands on rows the door covered with placeholders while it held the lock: every row ends with exactly one covering summary', async () => {
    // Enough history that rows ABOVE the newest-row floor are cut too: those the routine fold may take.
    for (let t = 1; t <= 40; t++) appendTurn(false);
    appendTurn(true);
    const throughSeq = (await assembleContext(AGENT, OWN)).outOfViewThroughSeq ?? 0;
    expect(throughSeq).toBeGreaterThan(0);
    // A fold of the same rows that holds the lock longer than the turn's patience (round 5: the
    // standing 300 s here), and that the door cannot set aside (not launched by the gate: a manual
    // or recovery compaction's shape).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    writers.mode = { [OWN]: 'slow:400000', [CHEAP]: 'slow:400000', [NEXT]: 'slow:400000' };
    const pressure = compaction.checkAndCompact(AGENT, OWN, 32_000, { leaving: { cause: 'full', throughSeq, rowsLeaving: 40 } });
    await realTurn();
    const ctx = await onTheClock(door());
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    await onTheClock(pressure);
    vi.useRealTimers();
    expect(coverCounts(), 'a row linked to two summaries').toEqual([]);
    writers.mode = {};
    const after = await door();   // the next turn's assembly, through the engine's door
    expect(lostRows(JSON.stringify(after.messages)), 'after the race').toEqual([]);
  }, 10_000);
});

describe('t140 round 4 — F2: placeholder rows reach the vault archive', () => {
  it('an outage of several turns with every writer cooling: every placeholder-covered row is archived', async () => {
    seedACut();
    await coolAll(OWN, CHEAP, NEXT);
    for (let t = 0; t < 4; t++) { await door(); appendTurn(t % 2 === 0); }
    await door();
    const covered = placeholderCoveredSeqs();
    expect(covered.length).toBeGreaterThan(0);
    const hw = getArchiveHighWaterMark(AGENT) ?? 0;
    expect(covered.filter((s) => s > hw), 'placeholder rows never archived').toEqual([]);
  }, 10_000);
});

describe('t140 round 4 — F3: the six behaviours the round-3 witnesses missed', () => {
  it('R2 (re-aimed round 5): a first writer its own transport gives up on leaves the turn to a fallback that needs 100 ms', async () => {
    writers.mode = { [OWN]: 'hang', [CHEAP]: 'slow:100' };
    seedACut();
    const ctx = await door();
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(placeholders(), 'the fallback folded the rows').toEqual([]);
  }, 5_000);

  it('R4 breaker open: a writer whose provider breaker is open is skipped, never dialed', async () => {
    recordPermanentFailure('p-own', 'no_balance', '402', AGENT);
    recordPermanentFailure('p-own', 'no_balance', '402', AGENT);
    seedACut();
    const ctx = await door();
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(writers.calls, 'the broken provider was dialed').not.toContain(OWN);
    expect(placeholders(), 'the next writer folded the rows').toEqual([]);
    // And every other path that asks for a writer (the pressure fold, the replacement) skips it too.
    expect(coldImport2.pickWriter(AGENT, OWN), 'a writer whose provider breaker is open is picked').not.toBe(OWN);
  }, 5_000);

  it('R6 no writer left: placeholders, and the owner is told', async () => {
    await coolAll(OWN, CHEAP, NEXT);
    seedACut();
    const ctx = await door();
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(writers.calls, 'nothing dialed').toEqual([]);
    expect(placeholders().length).toBeGreaterThan(0);
    expect(failingCards()).toBe(1);
  }, 5_000);

  it('R7 Stop after a writer already failed: no card', async () => {
    writers.mode = { [OWN]: '402', [CHEAP]: 'hang', [NEXT]: 'hang' };
    seedACut();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 80);
    const ctx = await door(stop.signal);
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(writers.calls[0]).toBe(OWN);
    expect(failingCards(), 'a Stop is not a failure, even after one').toBe(0);
  }, 5_000);

  it('R8 (re-aimed round 5): a lock held past the turn\'s patience by a holder that will not yield does not hold the door', async () => {
    seedACut();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let release!: () => void;
    const held = withLock(`compact:${AGENT}`, () => new Promise<void>((r) => { release = r; }), { ifBusy: 'wait' });
    const started = Date.now();
    const ctx = await onTheClock(door());
    // The turn's patience: the agent's provider declares none, so the standing 300 s of a server on this machine.
    expect(Date.now() - started, 'the door returned at the turn\'s patience, not when the holder let go').toBeLessThan(300_000 + 30_000);
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    release();
    await held;
  }, 20_000);

  it('R9 a placeholder whose rows a real summary already covers is dropped, not re-summarised', async () => {
    writers.mode = { [OWN]: '402', [CHEAP]: '402', [NEXT]: '402' };
    seedACut();
    await door();
    const ph = placeholders();
    expect(ph.length).toBeGreaterThan(0);
    // A real leaf over the same rows (the shape a race left behind before round 4).
    const rows = db().prepare('SELECT message_id FROM summary_messages WHERE summary_id = ?').all(ph[0].id) as Array<{ message_id: string }>;
    db().prepare("INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, descendant_count, created_at) VALUES ('sum-real', ?, 0, 'leaf', 'A real summary of those rows.', 8, '2026-01-01', '2026-01-01', ?, datetime('now'))").run(AGENT, rows.length);
    const link = db().prepare("INSERT INTO summary_messages (summary_id, message_id) VALUES ('sum-real', ?)");
    for (const r of rows) link.run(r.message_id);
    writers.mode = {};
    __resetSummaryWriterHealthForTests(); mockDb.current!.prepare("DELETE FROM healer_state WHERE scope LIKE 'writer_wait.%'").run();
    writers.calls = [];
    await replaceUncondensedPlaceholders(AGENT);
    expect(placeholders().find((p) => p.id === ph[0].id), 'the covered placeholder is gone').toBeUndefined();
    expect(writers.calls.length, 'one call per OTHER placeholder, none for the covered one').toBe(ph.length - 1);
  }, 6_000);
});

describe('t140 round 4 (re-aimed round 5) — F4: running past the turn\'s patience is not a writer failure', () => {
  it('a writer slower than the turn\'s patience raises no card; the turn does not wait on it again; the background, with no clock, uses it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    writers.mode = { [OWN]: 'slow:400000', [CHEAP]: 'slow:400000', [NEXT]: 'slow:400000' };
    seedACut();
    const ctx = await onTheClock(door());
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(placeholders().length, 'nobody answered inside the turn\'s patience').toBeGreaterThan(0);
    expect(failingCards(), 'slow is not failing').toBe(0);
    expect(coldImport2.pickWriter(AGENT, OWN), 'a turn does not wait on it again until it answers').not.toBe(OWN);
    writers.calls = [];
    clearOn({ kind: 'person-spoke', agentId: AGENT });   // the change that earns it another try
    await onTheClock(replaceUncondensedPlaceholders(AGENT));
    expect(placeholders()).toEqual([]);
    expect(writers.calls[0], 'the background used the agent\'s own writer, and nothing cut it').toBe(OWN);
    expect(coldImport2.pickWriter(AGENT, OWN), 'it answered: turns use it again').toBe(OWN);
  }, 20_000);
});

describe('t140 round 4 — card noise: one card per incident', () => {
  it('a flaky writer that fails, recovers and fails again within the hour raises ONE card', async () => {
    writers.mode = { [OWN]: '402', [CHEAP]: '402', [NEXT]: '402' };
    seedACut();
    await door();
    expect(failingCards()).toBe(1);
    writers.mode = {};
    __resetSummaryWriterHealthForTests(); mockDb.current!.prepare("DELETE FROM healer_state WHERE scope LIKE 'writer_wait.%'").run();
    await replaceUncondensedPlaceholders(AGENT);   // a real recovery: no placeholder left
    expect(placeholders()).toEqual([]);
    writers.mode = { [OWN]: '402', [CHEAP]: '402', [NEXT]: '402' };
    for (let t = 0; t < 14; t++) appendTurn(false);
    appendTurn(true);
    await door();
    expect(placeholders().length).toBeGreaterThan(0);
    expect(failingCards(), 'a second card for the same flaky writer inside the hour').toBe(1);
  }, 10_000);
});

describe('t140 round 4 — R-V333-12: the fallback never widens who sees the conversation', () => {
  // t268 round 5 (edited; v3.5 field fix 3: no Settings writer): the order is the agent's own model, then the Dojo's small LOCAL writer
  // (CHEAP here) — and nothing after it: no model on a provider nobody chose for summaries, however cheap.
  // v3.5 field fix 3: the 'with a Settings writer' clause is deleted with the setting (owner ruling: there is none).

  it('with NO Settings writer: the agent\'s own model, then the small local writer — never the cheapest cloud model', async () => {
    writers.mode = { [OWN]: 'empty' };
    seedACut();
    const ctx = await door();
    expect(lostRows(JSON.stringify(ctx.messages))).toEqual([]);
    expect(writers.calls.slice(0, 2)).toEqual([OWN, CHEAP]);
    expect(writers.calls, 'an enabled cloud model nobody chose for summaries').not.toContain(NEXT);
    expect(placeholders()).toEqual([]);
  }, 5_000);
});

describe('t140 round 4 — F1: a slow background fold holding the lock does not hold the turn', () => {
  // Round 6 (R-V333-15) re-aimed this clause: the turn does not wait for the fold to step out; the rows
  // are labelled now. Round 7 (re-review I2'): nor does it set the fold aside — the fold's own real
  // summaries land, and take their rows out of the notes.
  it('a slow background fold holding the lock is left alone and not waited for: the rows are labelled now, and the fold\'s own summaries land', async () => {
    for (let t = 1; t <= 40; t++) appendTurn(false);
    appendTurn(true);
    const throughSeq = (await assembleContext(AGENT, OWN)).outOfViewThroughSeq ?? 0;
    writers.mode = { [OWN]: 'slow:1500', [CHEAP]: 'ok' };
    // What the gate's pressure-fold launcher does (round 7: with no abort a turn could pull).
    const background = compaction.checkAndCompact(AGENT, OWN, 32_000, { leaving: { cause: 'full', throughSeq, rowsLeaving: 40 }, inTheBackground: true });
    await new Promise((r) => setTimeout(r, 20));
    // The background call is in flight on the slow writer; the door's own calls answer at once, so
    // the time below is the time to get the lock (round 5: the door no longer cuts a working writer).
    writers.mode = {};
    const started = Date.now();
    const ctx = await door();
    expect(Date.now() - started, 'the door did not wait out the background writer behind the lock').toBeLessThan(1_500);
    // Judged as of the moment the turn's view was built (the fold's summary, landing later, re-points rows).
    expect(lostRows(JSON.stringify(ctx.messages)), 'every row is in the turn\'s view, or labelled there').toEqual([]);
    const result = await background;
    expect(coverCounts()).toEqual([]);
    expect(result.leafCreated, 'the background fold was not cancelled: its summary landed').toBeTruthy();
    expect(coldImport2.pickWriter(AGENT, OWN), 'the slow writer is not blamed').toBe(OWN);
    await replaceUncondensedPlaceholders(AGENT);
    expect(placeholders(), 'the real summaries came after').toEqual([]);
    expect(coverCounts(), 'one note per row throughout').toEqual([]);
  }, 8_000);
});

// ════════════════════════════════════════════════════════════════════════════════════════
// ROUND 4, part 2 — A NOTE IS KNOWN BY A COLUMN, NEVER BY ITS TEXT. A model summary (or an imported
// or hand-written memory) can carry any text, including the note's own heading; identity that is
// content can be forged by content. Only `writeUncondensedPlaceholders` marks a row as a note.
// ════════════════════════════════════════════════════════════════════════════════════════
describe('t140 round 4 — a note is identified structurally, never by its heading', () => {
  it('a REAL model summary that happens to start with the heading survives the replacement, untouched and unsuperseded', async () => {
    seedACut();
    const rows = (db().prepare('SELECT id FROM messages WHERE agent_id = ? ORDER BY seq LIMIT 6').all(AGENT) as Array<{ id: string }>).map((r) => r.id);
    const forged = '[Not yet condensed] is how the crew labelled the unsorted crates; the rest were filed by bay.';
    const real = createLeafSummary(AGENT, forged, 30, rows, '2026-01-01T00:00:00.000Z', '2026-01-01T00:05:00.000Z');
    writers.calls = [];
    await replaceUncondensedPlaceholders(AGENT);
    const after = db().prepare('SELECT content FROM summaries WHERE id = ?').get(real.id) as { content: string } | undefined;
    expect(after?.content, 'a real summary was rewritten or deleted because of its words').toBe(forged);
    expect(writers.calls, 'nothing to replace').toEqual([]);
    expect((db().prepare('SELECT COUNT(*) AS n FROM summary_messages WHERE summary_id = ?').get(real.id) as { n: number }).n).toBe(rows.length);
  }, 5_000);
});

describe('a span no writer will take is split between two row groups', () => {
  it('the call and its answer end under the same real summary, though the middle by count falls between them', async () => {
    const say = (role: 'user' | 'assistant' | 'tool', content: string) => insertMessage({ agentId: AGENT, role, lane: 'owner', content });
    const rows = [
      say('user', 'How much is the boiler quote?'),
      say('assistant', JSON.stringify([{ type: 'tool_use', id: 'toolu_1', name: 'supplier_quote', input: { item: 'boiler' } }])),
      say('tool', JSON.stringify([{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'The boiler quote is 900.' }])),
      say('assistant', 'The quote came in at 900.'),
    ];
    const note = createLeafSummary(AGENT, 'placeholder', 10, rows.map((m) => m.id), rows[0].createdAt, rows[3].createdAt);
    db().prepare("UPDATE summaries SET kind = 'uncondensed' WHERE id = ?").run(note.id);
    for (const writer of [OWN, CHEAP]) markWaiting(AGENT, writer, spanKeyOf(getSummarySourceMessages(note.id)), 'cannot-hold');
    await replaceUncondensedPlaceholders(AGENT);
    const summaryOf = (id: string): string | undefined =>
      (db().prepare('SELECT summary_id FROM summary_messages WHERE message_id = ?').get(id) as { summary_id: string } | undefined)?.summary_id;
    expect(summaryOf(rows[1].id), 'the call is covered').toBeTruthy();
    expect(summaryOf(rows[2].id)).toBe(summaryOf(rows[1].id));
    expect(placeholders()).toEqual([]);
  });
});

// One span the writers answer empty says nothing about the writers and nothing about the notes after it:
// the queue passes it over (it is marked "cannot hold" for each writer) and keeps going.
describe('an empty answer about one span does not stop the background fold', () => {
  it('a placeholder the writers answer empty does not stop the placeholders after it', async () => {
    writers.mode = { [OWN]: '402', [CHEAP]: '402', [NEXT]: '402' };
    seedACut();
    await door();
    for (let t = 0; t < 14; t++) appendTurn(false);
    appendTurn(true);
    await door();
    // Two stand-in notes, oldest first: the order the replacement pass takes them.
    const notes = db().prepare(
      "SELECT id FROM summaries WHERE agent_id = ? AND kind = 'uncondensed' ORDER BY earliest_at ASC, id ASC",
    ).all(AGENT) as Array<{ id: string }>;
    expect(notes.length, 'two out-of-view cuts left two notes').toBeGreaterThan(1);
    const firstSpan = db().prepare(
      'SELECT m.id, m.content FROM summary_messages sm JOIN messages m ON m.id = sm.message_id WHERE sm.summary_id = ? ORDER BY m.seq',
    ).all(notes[0].id) as Array<{ id: string; content: string }>;
    const marker = /\[(u|a)\d+\]/.exec(firstSpan[0].content)?.[0] ?? '';
    expect(marker, 'the oldest row of the first note carries its marker').not.toBe('');
    // The writers answer again, but every one goes silent (answers empty) for a span holding that row.
    writers.mode = {};
    writers.emptyFor = marker;
    clearOn({ kind: 'person-spoke', agentId: AGENT });
    await replaceUncondensedPlaceholders(AGENT);
    const second = db().prepare('SELECT kind, content FROM summaries WHERE id = ?').get(notes[1].id) as { kind: string; content: string };
    expect(second.kind, 'the note after the emptied one is still a note').not.toBe('uncondensed');
    expect(second.content, 'the note after the emptied one got no real summary').toContain('Summary number');
    expect(placeholders(), 'the emptied note and the note after it are both gone').toEqual([]);
    for (const row of firstSpan) {
      const cover = db().prepare(
        "SELECT COUNT(*) AS n FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id WHERE sm.message_id = ? AND s.kind != 'uncondensed'",
      ).get(row.id) as { n: number };
      expect(cover.n, 'a row of the emptied note lost its note without gaining a summary').toBeGreaterThan(0);
    }
    expect(coverCounts(), 'one note per row throughout').toEqual([]);
  }, 10_000);
});
