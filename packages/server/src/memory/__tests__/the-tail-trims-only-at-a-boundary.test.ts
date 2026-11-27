// The tail's front is the newest compaction boundary: between boundaries the assembled
// conversation is a pure append, and a trim that binds is large, rare and reported loudly.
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

// Switchable OFF so the "compaction unavailable" probe is a real condition, not a description.
const summariser = { up: true, calls: 0 };

vi.mock('../../agent/model.js', () => ({
  callModel: async () => {
    summariser.calls++;
    if (!summariser.up) throw new Error('summary writer is down (fixture)');
    return {
      content: 'Earlier in this run the two sides worked through the crate inventory.',
      toolCalls: [],
      usage: {},
    };
  },
  getContextWindow: () => windowNow.value,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

import { assembleContext } from '../assembler.js';
import { clearOn } from '../writer.js';
import { insertMessage } from '../message-store.js';
import {
  checkAndCompact, estimateAssembledTokens, leavingFromView,
} from '../compaction.js';
// The low-yield backoff is module state: without this reset one probe brakes the next.
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { getFreshTailCount, contextWindowPolicy, estimateTokens } from '../budget.js';
import {
  tailTrimBlockGroups,
  groupsToDropForBudget, freshTailHorizon,
} from '../tail-horizon.js';
// Deep-compaction fixtures build a leaf summary by hand rather than via a throttled pass.
import { createLeafSummary } from '../dag.js';
import { runMigrations } from '../../db/migrations.js';
import {
  serialiseAssembly, runDeltas, discontinuities, renderTable, abridge,
  type TurnSnapshot, type TurnDelta,
} from './prefix-instrument.js';

const AGENT = 'agent-t94';
const MODEL = 'model-t94';
// A modest window, so pressure is real: getFreshTailCount(32000) = 40 rows.
const WINDOW = 32_000;
// The token trim's quantum in groups; in this fixture one row is one group.
const TOKEN_BLOCK_GROUPS = tailTrimBlockGroups(40);
const windowNow = { value: WINDOW };

const db = (): Database.Database => mockDb.current!;

function seedModel(contextWindow = WINDOW): void {
  db().prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:11434/v1')",
  ).run();
  db().prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'local-mix', 'Local Mix', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, contextWindow);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'Instrument', MODEL);
}

// Fictional conversation bodies: long enough for a real budget, deterministic in bytes.
const ASKS = [
  'How many crates are still unlabelled in the back row of the depot?',
  'Which of the overnight deliveries needs a signature before noon?',
  'Can the second pallet be split across the two short shelves?',
  'What is left on the inventory sheet for the blue bins?',
  'Does the loading bay door still need the replacement latch?',
];
const REPLIES = [
  'Fourteen crates are unlabelled; eleven are in the back row and three sit by the ramp. '
  + 'I have written the row numbers on the clipboard so the count can be checked by hand. '
  + 'The labels themselves are in the second drawer and there are enough for the whole run.',
  'Two of the overnight deliveries need a signature, and both are flagged on the manifest. '
  + 'I have put them at the front of the queue so nothing waits behind an unsigned pallet. '
  + 'The rest can be checked in at any point during the afternoon without a holdup.',
  'The second pallet splits cleanly into two halves of nine boxes each, which fits both '
  + 'short shelves with a hand-width to spare. Nothing needs restacking to make it work, '
  + 'and the heavier half should go on the lower shelf so the rack stays balanced.',
  'The inventory sheet still has the blue bins open: six counted, four to go, and one of the '
  + 'four has a torn lid that should be swapped before it is counted at all. I have noted the '
  + 'swap on the same line so the count and the repair do not drift apart.',
  'The loading bay latch is still the temporary one. It holds, but it has to be lifted twice '
  + 'to seat, and that is the sort of thing that gets forgotten on a busy morning. The '
  + 'replacement is in the parts bin and takes about ten minutes with one spanner.',
];

let turnNo = 0;

// One outer turn of a fictional conversation: the ask, then the answer.
function appendTurn(): void {
  turnNo++;
  db().prepare(
    `INSERT OR IGNORE INTO turns (agent_id, turn_number, kind, started_at, ended_at, exit_reason, answered)
     VALUES (?, ?, 'user', datetime('now'), NULL, NULL, 0)`,
  ).run(AGENT, turnNo);
  insertMessage({
    agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner',
    content: `[t${turnNo}] ${ASKS[turnNo % ASKS.length]}`, turnNumber: turnNo,
  });
  insertMessage({
    agentId: AGENT, role: 'assistant', lane: 'owner',
    content: `[t${turnNo}] ${REPLIES[turnNo % REPLIES.length]}`, turnNumber: turnNo,
  });
}

// Every routine pass that compacted, with its numbers, so later clauses can read the yield.
const passLog: Array<{ turn: number; leafCreated: number; tokensReclaimed: number }> = [];

// The production pre-call gate's routine arm, awaited here so the run is deterministic.
async function runRoutineCompactionGate(): Promise<{ leafCreated: number; tokensReclaimed: number } | null> {
  const { view } = await estimateAssembledTokens(AGENT, windowNow.value, MODEL);
  const leaving = leavingFromView(view);
  if (!leaving && view.summaryRawTokens <= view.summaryTokens) return null;
  try {
    const r = await checkAndCompact(AGENT, MODEL, windowNow.value, {
      leaving,
    });
    return r.leafCreated > 0
      ? { leafCreated: r.leafCreated, tokensReclaimed: r.tokensReclaimed }
      : null;
  } catch {
    return null;
  }
}

interface RunOptions {
  turns: number;
  /** Run the compaction gate between turns (the production shape). */
  compaction?: boolean;
  /** Called after each turn's rows are written, before the assembly. */
  between?: (turn: number) => Promise<void> | void;
}

async function driveRun(opts: RunOptions): Promise<TurnSnapshot[]> {
  const snaps: TurnSnapshot[] = [];
  for (let t = 1; t <= opts.turns; t++) {
    // Yield between simulated turns: without it the loop starves the vitest worker's runner.
    await new Promise<void>((resolve) => setImmediate(resolve));
    appendTurn();
    let note = '';
    const pass = opts.compaction === false ? null : await runRoutineCompactionGate();
    if (pass) { passLog.push({ turn: t, ...pass }); note = 'compaction ran'; }
    if (opts.between) await opts.between(t);
    const ctx = await assembleContext(AGENT, MODEL);
    snaps.push({
      turn: t,
      messages: JSON.parse(JSON.stringify(ctx.messages)) as unknown[],
      entryIds: ctx.messageEntryIds ? [...ctx.messageEntryIds] : undefined,
      note: note || (ctx.freshTailDropped ? `freshTailDropped=${ctx.freshTailDropped}` : ''),
    });
  }
  return snaps;
}

beforeEach(() => {
  turnNo = 0;
  passLog.length = 0;
  __resetBrakesForTests();
  summariser.up = true;
  summariser.calls = 0;
  windowNow.value = WINDOW;
  mockDb.current = new Database(':memory:');
  runMigrations();
  seedModel();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

// ── §0 THE INSTRUMENT ITSELF ───────────────────────────────────────────────────────────

describe('t94 §0 — the instrument aligns by CONTENT, never by position', () => {
  const snap = (turn: number, contents: string[]): TurnSnapshot => ({
    turn, messages: contents.map((c) => ({ role: 'user', content: c })),
  });

  it('a pure APPEND reads append-only, with zero front drop and zero shift', () => {
    const d = runDeltas([snap(1, ['a', 'b']), snap(2, ['a', 'b', 'c'])])[0];
    expect(d.appendOnly).toBe(true);
    expect(d.droppedFromFront).toBe(0);
    expect(d.shift).toBe(0);
    expect(d.firstMovedIndex).toBeNull();
    expect(d.reprefillBytes).toBe(d.bytesAfter - d.bytesBefore);
  });

  it('a FRONT-TRIM is named as a front-trim and not as "everything changed"', () => {
    const d = runDeltas([snap(1, ['a', 'b', 'c', 'd']), snap(2, ['c', 'd', 'e'])])[0];
    expect(d.appendOnly).toBe(false);
    expect(d.droppedFromFront).toBe(2);
    expect(d.shift).toBe(-2);
    expect(d.survivors).toBe(2);
    // Only message 0's JSON envelope (26 bytes) survives, so the rest of the later array re-prefills.
    expect(d.commonBytes).toBe(26);
    expect(d.reprefillBytes).toBe(d.bytesAfter - d.commonBytes);
  });

  it('a row rewritten IN PLACE is named at its own index, not at the front', () => {
    const d = runDeltas([snap(1, ['a', 'b', 'c']), snap(2, ['a', 'b', 'CHANGED', 'd'])])[0];
    expect(d.appendOnly).toBe(false);
    expect(d.droppedFromFront).toBe(0);
    expect(d.firstMovedIndex).toBe(2);
  });

  it('a PREFIX INSERTION reads as a positive shift with nothing dropped', () => {
    const d = runDeltas([snap(1, ['b', 'c']), snap(2, ['summary', 'b', 'c'])])[0];
    expect(d.droppedFromFront).toBe(0);
    expect(d.shift).toBe(1);
    expect(d.appendOnly).toBe(false);
  });

  it('serialisation is the bytes of the array and nothing else', () => {
    expect(serialiseAssembly([{ role: 'user', content: 'x' }]))
      .toBe('{"role":"user","content":"x"}');
  });
});

// ── §1 THE OWNER'S SHAPE, AND THAT IT IS GONE ──────────────────────────────────────────
describe('t94 §1 — a long run is append-only between compaction boundaries', () => {
  it('48 turns on a window with room: NOTHING is condensed and every turn is a pure append (t140)', async () => {
    const snaps = await driveRun({ turns: 48 });
    const deltas = runDeltas(snaps);

    // eslint-disable-next-line no-console
    console.log(renderTable(
      't94 D0 / t140 — 48 fictional turns, 32K window (row cap 40), routine gate on, view never full',
      deltas, abridge(deltas),
    ));

    expect(passLog, 'no condense: the view is not full and nothing is leaving it').toEqual([]);
    expect(discontinuities(deltas)).toEqual([]);
    for (const d of deltas) {
      expect(
        { turn: d.turn, appendOnly: d.appendOnly, dropped: d.droppedFromFront, moved: d.firstMovedIndex },
      ).toEqual({ turn: d.turn, appendOnly: true, dropped: 0, moved: null });
    }
  }, 120_000);

  it('220 turns: every turn append-only except the condense boundaries, and those are RARE', async () => {
    // 220 turns so the live view genuinely fills the 32K window and a condense is reached.
    const snaps = await driveRun({ turns: 220 });
    const deltas = runDeltas(snaps);
    const bad = discontinuities(deltas);

    // eslint-disable-next-line no-console
    console.log(renderTable(
      't94 D0 / t140 — 220 fictional turns, 32K window (row cap 40), routine gate on',
      deltas, abridge(deltas),
    ));

    for (const d of deltas) {
      if (d.note === 'compaction ran') continue;
      expect(
        { turn: d.turn, appendOnly: d.appendOnly, dropped: d.droppedFromFront, moved: d.firstMovedIndex },
      ).toEqual({ turn: d.turn, appendOnly: true, dropped: 0, moved: null });
    }
    expect(bad.length).toBeGreaterThan(0);
    for (const d of bad) expect(d.note).toBe('compaction ran');
    expect(deltas.filter((d) => (d.note ?? '').includes('freshTailDropped')).map((d) => d.turn)).toEqual([]);
    expect(bad.length).toBeLessThanOrEqual(Math.ceil(deltas.length / 50));
  }, 300_000);

  it('the front of the conversation does not move between boundaries', async () => {
    const snaps = await driveRun({ turns: 30 });
    const deltas = runDeltas(snaps);
    const nibbles = deltas.filter((d) => d.droppedFromFront > 0 && d.note !== 'compaction ran');
    expect(nibbles.map((d) => `turn ${d.turn} dropped ${d.droppedFromFront}`)).toEqual([]);
  }, 120_000);

  it('the row cap is a FLOOR, not a ceiling: the tail outgrows it', async () => {
    const cap = getFreshTailCount(WINDOW);
    expect(cap).toBe(40);
    const snaps = await driveRun({ turns: 34 });
    const last = snaps[snaps.length - 1].messages as Array<{ content: unknown }>;
    const conversation = last.filter((m) => JSON.stringify(m.content).includes('[t'));
    expect(conversation.length).toBeGreaterThan(cap);
  }, 120_000);
});

// ── §2 BACKWARDS-LIFECYCLE PROBES ─────────────────────────────────────────────────
describe('t94 §2 — the lifecycle probes', () => {
  it('compaction UNAVAILABLE: the tail grows, and the token trim cuts LARGE and RARE', async () => {
    // 200 turns so a hard stop genuinely binds and the cadence claim sees a real trim.
    summariser.up = false;
    const snaps = await driveRun({ turns: 200 });
    const deltas = runDeltas(snaps);
    const bad = discontinuities(deltas);

    // eslint-disable-next-line no-console
    console.log(renderTable(
      't94 D6 — 200 turns with the summary writer DOWN (no compaction can run)',
      deltas, abridge(deltas),
    ));

    expect(summariser.calls).toBeGreaterThan(0);                  // compaction WAS attempted
    expect(bad.length).toBeGreaterThan(0);                        // and a hard stop did bind

    // A positive shift is a front retreating: nothing may legitimately insert ahead of the conversation here.
    for (const d of deltas) expect({ turn: d.turn, shift: d.shift }).toEqual({ turn: d.turn, shift: Math.min(0, d.shift) });

    // LARGE: every trim takes at least a whole token block off the front, never a nibble.
    for (const d of bad) expect(d.droppedFromFront).toBeGreaterThanOrEqual(TOKEN_BLOCK_GROUPS);

    // The first cut takes the whole half-the-tail bound: seven blocks of a 288-group span.
    expect(bad[0].droppedFromFront).toBe(7 * TOKEN_BLOCK_GROUPS);
    // The first cut's lead varies with the system prompt, so only later gaps are pinned.
    expect(bad.length).toBeGreaterThanOrEqual(3);
    for (const d of bad.slice(1)) expect(d.droppedFromFront % TOKEN_BLOCK_GROUPS).toBe(0);
    for (let i = 2; i < bad.length; i++) expect(bad[i].turn - bad[i - 1].turn).toBeGreaterThanOrEqual(15);

    expect(bad.length).toBeLessThanOrEqual(Math.floor(deltas.length / 20));
  }, 300_000);

  it('a session reset restarts the tail — a legitimate discontinuity, and exactly one', async () => {
    const first = await driveRun({ turns: 12 });
    db().prepare("UPDATE agents SET session_started_at = datetime('now', '+1 second') WHERE id = ?")
      .run(AGENT);
    await new Promise((r) => setTimeout(r, 1100));
    const second = await driveRun({ turns: 8 });
    const across = runDeltas([first[first.length - 1], second[0]]);
    expect(across[0].appendOnly).toBe(false);             // declared: the session restarted
    for (const d of runDeltas(second)) {
      if (d.note === 'compaction ran') continue;
      expect(d.appendOnly).toBe(true);
    }
  }, 120_000);

  it('a model switch mid-run is append-only: the boundary is not a function of the window', async () => {
    const before = await driveRun({ turns: 24 });
    // A smaller box: 32K to 24K drops the row cap from 40 to 24 and the budget with it.
    windowNow.value = 24_000;
    db().prepare('UPDATE models SET context_window = 24000 WHERE id = ?').run(MODEL);
    const after = await driveRun({ turns: 10 });

    // 16K is not a probe of this: there every turn lands in the empty-context fallback.
    const across = runDeltas([before[before.length - 1], ...after]);
    const bad = discontinuities(across);
    expect(across[0].appendOnly).toBe(true);              // the switch turn itself
    expect(bad).toEqual([]);
    expect(passLog).toEqual([]);
    expect(before.length + after.length).toBe(34);
  }, 120_000);
});

// ── §3 THE WARNING SURVIVES FOR THE RARE LARGE TRIM ─────────────────────────
describe('t94 §3 — the rare large trim is still counted and still loud', () => {
  it('a tail that cannot fit reports freshTailDropped, and it is a LARGE number', async () => {
    // Enormous fictional results so the token ceiling binds rather than the row cap.
    for (let t = 1; t <= 10; t++) {
      turnNo = t;
      insertMessage({
        agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner',
        content: `[t${t}] ${ASKS[t % ASKS.length]}`, turnNumber: t,
      });
      insertMessage({
        agentId: AGENT, role: 'assistant', lane: 'owner',
        content: `[t${t}] ` + 'the depot inventory line repeats for a long while. '.repeat(260),
        turnNumber: t,
      });
    }
    const ctx = await assembleContext(AGENT, MODEL);
    expect(ctx.freshTailDropped ?? 0).toBeGreaterThan(0);
  }, 60_000);
});

// ── §4 THE FLOOR, AND WHY THE UNPRESSURED PREFIX CANNOT HAVE MOVED ────────────────

describe('t94 §4 — an unpressured agent takes the pre-t94 path exactly', () => {
  it('a conversation shorter than the row cap asks for the row cap and filters nothing', async () => {
    const policy = contextWindowPolicy(WINDOW, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
    expect(policy.freshTailCount).toBe(40);
    for (let t = 1; t <= 10; t++) appendTurn();                 // 20 rows, nothing compacted
    const h = freshTailHorizon(AGENT, policy);
    expect({ requestRows: h.requestRows, keepFromSeq: h.keepFromSeq, unreadRows: h.unreadRows })
      .toEqual({ requestRows: 40, keepFromSeq: 0, unreadRows: 0 });
  });

  it('a tail inside its token grant drops nothing at all', () => {
    const groups = Array.from({ length: 50 }, () => 100);       // 5,000 tokens
    expect(groupsToDropForBudget(groups, 25_624, tailTrimBlockGroups(40))).toBe(0);
  });

  it('the same assembly twice is byte-identical, and a quiet turn only appends', async () => {
    for (let t = 1; t <= 6; t++) appendTurn();
    const a = JSON.stringify((await assembleContext(AGENT, MODEL)).messages);
    const b = JSON.stringify((await assembleContext(AGENT, MODEL)).messages);
    expect(b).toBe(a);
  });
});

// ── §5 THE TWO QUANTA, AS UNITS ────────────────────────────────────────────────────────
describe('t94 §5 — the trim quanta', () => {
  const block = tailTrimBlockGroups(40);

  it('the block is half a row cap, with a floor', () => {
    expect([tailTrimBlockGroups(24), tailTrimBlockGroups(40), tailTrimBlockGroups(64), tailTrimBlockGroups(80)])
      .toEqual([12, 20, 32, 40]);
    expect(tailTrimBlockGroups(4)).toBe(8);                      // the floor
  });

  it('a drop is the WHOLE half-the-tail bound, never the minimum that fits', () => {
    // The drop is the half-the-tail bound, asserted where it is larger than block plus margin.
    const groups = Array.from({ length: 100 }, () => 100);
    const drop = groupsToDropForBudget(groups, 9_000, block);
    expect(drop % block).toBe(0);
    expect(drop).toBe(Math.floor(Math.floor(100 / 2) / block) * block);

    // The case that distinguishes the two rules: the bound is taken, not the margin.
    const big = [...Array.from({ length: 40 }, () => 1_000), ...Array.from({ length: 248 }, () => 10)];
    expect(big.length).toBe(288);
    const bigDrop = groupsToDropForBudget(big, 3_000, block);
    expect(bigDrop).toBe(Math.floor(Math.floor(288 / 2) / block) * block);
    expect(bigDrop).toBe(140);
    expect(bigDrop).toBeGreaterThan(2 * block);          // strictly more than the margin rule
    expect(big.slice(bigDrop).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3_000);
    expect(bigDrop).toBeLessThanOrEqual(Math.floor(big.length / 2));
  });

  it('it never cuts more than half the live conversation in one pass, so the margin is capped', () => {
    // The half-bound refuses the margin: a tail that cannot afford it does not pay it.
    const groups = [...Array.from({ length: 20 }, () => 1_000), ...Array.from({ length: 30 }, () => 10)];
    const drop = groupsToDropForBudget(groups, 1_000, block);
    expect(drop).toBe(block);
    expect(drop).toBeLessThanOrEqual(Math.floor(groups.length / 2));
  });

  it('but FIT OVERRIDES THE HALF-BOUND — the hard window is not negotiable', () => {
    // FIT OVERRIDES THE HALF-BOUND: a moved prefix beats a prompt the provider refuses.
    const groups = Array.from({ length: 45 }, () => 1_000);
    const drop = groupsToDropForBudget(groups, 1_500, block);
    expect(drop).toBe(44);
    expect(groups.slice(drop).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1_500);
  });

  it('one group that alone exceeds the budget still rides, with nothing dropped past it', () => {
    expect(groupsToDropForBudget([50_000], 1_000, block)).toBe(0);
  });
});

// ── §6 WHICH NUMBER THE TRIMMER ENFORCES, WITH ITS UNIT ───────────────────────────

describe('t94 §6 — the budget, named, with its unit', () => {
  it('the token budget on a declared 131K window is ~104K tokens and never bound at 80K', () => {
    const policy = contextWindowPolicy(131_072, { toolPayloadTokens: 17_502, maxOutputTokens: 4096 });
    expect(policy.assemblyBudgetTokens).toBe(Math.floor(0.96 * 131_072) - (17_502 + 4_096));
    expect(policy.assemblyBudgetTokens).toBe(104_231);
    expect(policy.assemblyBudgetTokens).toBeGreaterThan(80_000);
  });

  it('the ROW budget on the same window is 64 rows, and it is a ladder rung', () => {
    expect(getFreshTailCount(131_072)).toBe(64);
    expect([getFreshTailCount(8_000), getFreshTailCount(32_000),
            getFreshTailCount(128_000), getFreshTailCount(200_000)]).toEqual([24, 40, 64, 80]);
  });

  it('a NULL context_window still inherits 200,000 — a cloud number on a local box', () => {
    const policy = contextWindowPolicy(200_000, { toolPayloadTokens: 17_502, maxOutputTokens: 4096 });
    expect(policy.freshTailCount).toBe(80);
    expect(policy.assemblyBudgetTokens).toBe(170_402);
  });
});

// The one legitimate discontinuity is a compaction, so the seam with compaction decides cadence.
describe('t94 §7 — the seam: a compaction backlog drains across consecutive turns', () => {
  it('a 300-row backlog costs exactly one discontinuity: one fold of the rows the token trim would cut', async () => {
    // The backlog arrives while the writer is down, the state §2 ends in; two turns give a snapshot.
    summariser.up = false;
    for (let t = 1; t <= 148; t++) appendTurn();
    const before = await driveRun({ turns: 2 });
    __resetBrakesForTests();

    passLog.length = 0;
    summariser.up = true;
    // A writer that failed is not dialled again until something changes; its model answering is that change.
    clearOn({ kind: 'writer-answered', providerKey: 'p', modelId: MODEL });
    const after = await driveRun({ turns: 25 });
    const deltas = runDeltas([...before.slice(-1), ...after]);
    const bad = discontinuities(deltas);

    // eslint-disable-next-line no-console
    console.log(renderTable(
      't94 D3 / t140 — the backlog: 300 rows since the boundary, writer back up, 25 turns after',
      deltas, abridge(deltas),
    ));
    // eslint-disable-next-line no-console
    console.log(`t140 §7 — folds: ${JSON.stringify(passLog)}`);

    expect(bad.map((d) => ({ turn: d.turn, note: d.note }))).toEqual([{ turn: 1, note: 'compaction ran' }]);
    expect(passLog.map((p) => p.turn)).toEqual([1]);
    expect(deltas.length).toBe(25);
    expect(deltas.filter((d) => d.appendOnly).length).toBe(deltas.length - 1);

    const summarised = (db().prepare(
      `SELECT COUNT(*) AS n FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id WHERE s.agent_id = ?`,
    ).get(AGENT) as { n: number }).n;
    expect(summarised).toBe(7 * TOKEN_BLOCK_GROUPS);
    expect(deltas.filter((d) => (d.note ?? '').includes('freshTailDropped')).map((d) => d.turn)).toEqual([]);
  }, 300_000);
});

// ── §8 THE LARGE TRIM IS LOUD IN THE CHANNEL A PERSON READS ──────────────────────────

describe('t94 §8 — the horizon\'s large trim reaches FA-M1', () => {
  it('a large trim lands in freshTailDropped, and the number is a whole block', async () => {
    // 200 turns with no compaction possible: the hard stops bind and the count must be big.
    summariser.up = false;
    const snaps = await driveRun({ turns: 200 });
    const notes = snaps.map((s) => s.note).filter((n) => n && n.startsWith('freshTailDropped='));
    expect(notes.length).toBeGreaterThan(0);
    const counts = [...new Set(notes.map((n) => Number(n!.split('=')[1])))];
    // Never a nibble: every reported drop is at least one token block (20 groups here).
    for (const c of counts) expect(c).toBeGreaterThanOrEqual(tailTrimBlockGroups(40));
  }, 300_000);

  it('an unpressured agent still reports zero, so the toast does not cry wolf', async () => {
    for (let t = 1; t <= 8; t++) appendTurn();
    const ctx = await assembleContext(AGENT, MODEL);
    expect(ctx.freshTailDropped ?? 0).toBe(0);
  });
});

// The gate's dry run must count the rows the assembler will actually send.
describe('t94 §9 / t100 — the gate measures the tail the assembler actually sends', () => {
  it('the common case: the gate sees the WHOLE span, and it is the assembler\'s own set', async () => {
    const policy = contextWindowPolicy(WINDOW, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
    for (let t = 1; t <= 34; t++) appendTurn();             // 68 rows, nothing compacted yet

    const horizon = freshTailHorizon(AGENT, policy);
    const est = await estimateAssembledTokens(AGENT, WINDOW, MODEL);
    const ctx = await assembleContext(AGENT, MODEL);
    const liveRows = (ctx.messages as Array<{ content: unknown }>)
      .filter((m) => JSON.stringify(m.content).includes('[t')).length;

    expect(horizon.rowsSinceBoundary).toBe(68);
    expect(est.freshTailCount).toBe(68);                     // the span, not the 40-row cap
    expect(est.freshTailCount).toBeGreaterThan(policy.freshTailCount);
    // Asserted against the assembled array too: the horizon struct alone is satisfied by a wrong read.
    expect(horizon.rowsSinceBoundary - est.freshTailCount).toBe(0);
    expect(est.freshTailCount).toBe(liveRows);
  }, 120_000);

  // Past a real boundary the span is filtered to it, and the gate counts the same rows.
  it('the ANCHORED case: a short span past a real boundary is filtered, and the gate agrees', async () => {
    const cap = getFreshTailCount(WINDOW);
    const policy = contextWindowPolicy(WINDOW, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
    for (let t = 1; t <= 60; t++) appendTurn();              // 120 rows in the session

    // A hand-built leaf summary is the deterministic way to sit past a boundary with few rows live.
    const covered = db().prepare(
      'SELECT id FROM messages WHERE agent_id = ? ORDER BY seq ASC LIMIT 110',
    ).all(AGENT) as Array<{ id: string }>;
    expect(covered.length).toBe(110);
    createLeafSummary(AGENT, 'The depot inventory run so far, condensed.', 400,
      covered.map((r) => r.id), '2026-01-01 00:00:00', '2026-01-02 00:00:00');

    const horizon = freshTailHorizon(AGENT, policy);
    expect(horizon.rowsSinceBoundary).toBe(10);
    expect(horizon.rowsSinceBoundary, 'the state: BELOW the cap, past a real boundary')
      .toBeLessThan(cap);
    expect(horizon.anchorSeq).toBeGreaterThan(0);
    // With an anchor the front is the boundary, not the newest cap rows.
    expect(horizon.keepFromSeq).toBe(horizon.anchorSeq + 1);
    expect(horizon.requestRows).toBe(10);

    // The identity: the gate counts what the assembler sends, the ten live rows.
    const est = await estimateAssembledTokens(AGENT, WINDOW, MODEL);
    const ctx = await assembleContext(AGENT, MODEL);
    const liveRows = (ctx.messages as Array<{ content: unknown }>)
      .filter((m) => JSON.stringify(m.content).includes('[t')).length;
    expect(liveRows).toBe(10);
    expect(est.freshTailCount).toBe(10);
    expect(est.freshTailCount).toBe(liveRows);

    const live = (ctx.messages as Array<{ content: unknown }>)
      .map((m) => JSON.stringify(m.content)).join('\n');
    const leaked = db().prepare(
      `SELECT m.content AS content FROM messages m
         JOIN summary_messages sm ON sm.message_id = m.id
        WHERE m.agent_id = ?`,
    ).all(AGENT) as Array<{ content: string }>;
    expect(leaked.length).toBe(110);
    expect(leaked.filter((r) => live.includes(r.content.slice(0, 60))).map((r) => r.content.slice(0, 30)))
      .toEqual([]);
  }, 120_000);
});

// The floor ask must never re-admit rows a compaction summary already covers.
describe('t94 §10 — a compaction with its divider throttled still costs ONE discontinuity', () => {
  it('the floor admits the row cap and nothing a summary already covers', async () => {
    const cap = getFreshTailCount(WINDOW);
    const dropDivider = () => {
      db().prepare("DELETE FROM messages WHERE agent_id = ? AND content LIKE '%Memory Compacted%'")
        .run(AGENT);
    };
    // A condense fires only once the view is full, so the run is driven to that point.
    const snaps = await driveRun({ turns: 150, between: dropDivider });
    const deltas = runDeltas(snaps);
    const bad = discontinuities(deltas);

    // eslint-disable-next-line no-console
    console.log(renderTable(
      't94 I1 — 48 turns with the compaction divider deleted every turn (the throttled case)',
      deltas, abridge(deltas),
    ));

    // ONE discontinuity, and it is the compaction.
    expect(bad.map((d) => d.note)).toEqual(['compaction ran']);

    // On the compaction turn's own array: at least the row cap, and no summarised row.
    const compactionTurn = bad[0].turn;
    const arr = snaps[compactionTurn - 1].messages as Array<{ content: unknown }>;
    const conversationRows = arr.filter((m) => JSON.stringify(m.content).includes('[t'));
    expect(conversationRows.length).toBeGreaterThanOrEqual(cap);

    const summarised = db().prepare(
      `SELECT m.content AS content FROM messages m
         JOIN summary_messages sm ON sm.message_id = m.id
         JOIN summaries s ON s.id = sm.summary_id
        WHERE s.agent_id = ?`,
    ).all(AGENT) as Array<{ content: string }>;
    expect(summarised.length).toBeGreaterThan(0);                 // something WAS summarised
    const live = arr.map((m) => JSON.stringify(m.content)).join('\n');
    const leaked = summarised.filter((r) => live.includes(r.content.slice(0, 60)));
    expect(leaked.map((r) => r.content.slice(0, 40))).toEqual([]);
  }, 180_000);
});

// A floor state past a real boundary re-anchors to the boundary instead of scrolling.
describe('t109 §11 — the deep-compaction floor re-anchors instead of trimming per turn', () => {
  it('⚠ E: a mid-session switch to a LARGER window is append-only for every turn after it', async () => {
    // A hand-built deep fold: the fixture needs a boundary with rows_since at the old cap.
    await driveRun({ turns: 40, compaction: false });
    const deep = db().prepare('SELECT id FROM messages WHERE agent_id = ? ORDER BY seq ASC LIMIT 40').all(AGENT) as Array<{ id: string }>;
    createLeafSummary(AGENT, 'The depot inventory run so far, condensed.', 400, deep.map((r) => r.id), '2026-01-01 00:00:00', '2026-01-02 00:00:00');
    // One quiet turn first, so what follows measures the window switch alone.
    const before = await driveRun({ turns: 1, compaction: false });

    // 32K -> 128K steps the cap above rows_since, so the horizon sits at its floor.
    const capBefore = getFreshTailCount(WINDOW);
    windowNow.value = 128_000;
    db().prepare('UPDATE models SET context_window = 128000 WHERE id = ?').run(MODEL);
    const capAfter = getFreshTailCount(128_000);
    expect(capAfter, 'precondition: the cap really did step UP').toBeGreaterThan(capBefore);

    const h = freshTailHorizon(AGENT, contextWindowPolicy(128_000, { toolPayloadTokens: 1000, maxOutputTokens: 4096 }));
    expect(h.rowsSinceBoundary, 'precondition: BELOW the cap, not at it').toBeLessThan(capAfter);
    expect(h.anchorSeq, 'precondition: and there is a boundary to anchor to').toBeGreaterThan(0);

    const after = await driveRun({ turns: 8 });
    const across = runDeltas([before[before.length - 1], ...after]);

    // eslint-disable-next-line no-console
    console.log(renderTable(
      't109 E — 8 turns after a mid-session switch to a LARGER window (32K -> 128K)',
      across, across,
    ));

    const bad = discontinuities(across);
    for (const d of bad) expect(d.note, 'the only legitimate discontinuity is a compaction').toBe('compaction ran');
    expect(bad.length, 'and not one per turn').toBeLessThanOrEqual(1);
  }, 300_000);

  it('⚠ E, THE OTHER DIRECTION: the floor still applies where there is nothing to anchor to', () => {
    // With no boundary the floor stays unfiltered, so a young conversation is not clipped.
    const policy = contextWindowPolicy(WINDOW, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
    const h = freshTailHorizon(AGENT, policy);
    expect(h.anchorSeq, 'precondition: nothing is compacted').toBe(0);
    expect(h.keepFromSeq, 'no filter — literally the pre-t94 call').toBe(0);
    expect(h.requestRows).toBe(policy.freshTailCount);
    expect(h.unreadRows).toBe(0);
  });
});
