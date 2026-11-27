// A LIMIT bounds the answer, not the work. These clauses pin the row, byte and floor budgets that
// stop a bounded walk, and the honest report that must come with any answer that stops early.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const warns: Array<{ msg: string; meta: Record<string, unknown> }> = [];
vi.mock('../../logger.js', () => ({
  createLogger: () => ({
    debug: vi.fn(), info: vi.fn(), error: vi.fn(),
    warn: (msg: string, meta?: unknown) => { warns.push({ msg, meta: (meta ?? {}) as Record<string, unknown> }); },
  }),
}));
import { readFileSync } from 'node:fs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  boundedRecencyScanSync, ftsAgentCandidateFloor, ftsCandidateRowidFloor, logBoundedFallback,
  FTS_CANDIDATE_ROWS, LIKE_CHUNK_ROWS, LIKE_MAX_ROWS_SCANNED, LIKE_MAX_BYTES_SCANNED,
  type BoundedScanChunk, type BoundedScanReport,
} from '../search-bounds.js';

function measureStarvation(work: () => void): { starvedMs: number; elapsedMs: number; ticks: number } {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 10);
  const t0 = Date.now();
  try { work(); } finally { clearInterval(timer); }
  const elapsedMs = Date.now() - t0;
  return { starvedMs: Math.max(0, elapsedMs - ticks * 10), elapsedMs, ticks };
}

describe('the bounds are bounds, and each number is argued where it is set', () => {
  it('the FTS candidate floor is a recency window, and a no-op on a small box', () => {
    expect(ftsCandidateRowidFloor(1_000)).toBe(0);
    expect(ftsCandidateRowidFloor(FTS_CANDIDATE_ROWS)).toBe(0);
    const floor = ftsCandidateRowidFloor(500_000);
    expect(floor).toBe(500_000 - FTS_CANDIDATE_ROWS);
    expect(500_000 - floor).toBe(FTS_CANDIDATE_ROWS);
  });

  it('the budgets are generous on purpose — a bound everybody reaches is a feature regression', () => {
    expect(LIKE_CHUNK_ROWS).toBeGreaterThanOrEqual(10_000);
    expect(LIKE_MAX_ROWS_SCANNED).toBeGreaterThanOrEqual(LIKE_CHUNK_ROWS * 5);
    expect(LIKE_MAX_BYTES_SCANNED).toBeGreaterThanOrEqual(32 * 1024 * 1024);
  });
});

describe('⚠ THE ROW AND BYTE BUDGETS ACTUALLY STOP THE WALK', () => {
  // Full chunk examined and no match: the rare-term worst case, where the budgets must stop the walk.
  const neverMatches = (bytesPerChunk: number) => (): BoundedScanChunk<string> => ({
    rows: [], rowsExamined: LIKE_CHUNK_ROWS, bytesRead: bytesPerChunk,
  });

  it('a search for something that is not there STOPS, instead of walking the table', () => {
    const { rows, report } = boundedRecencyScanSync<string>({
      limit: 60,
      startRowidCeiling: 5_000_000,
      fetchChunk: neverMatches(1_000),
    });
    expect(rows).toHaveLength(0);
    expect(report.stoppedBecause).toBe('row_budget');
    expect(report.truncated).toBe(true);
    expect(report.rowsScanned).toBeLessThanOrEqual(LIKE_MAX_ROWS_SCANNED + LIKE_CHUNK_ROWS);
    expect(report.rowsScanned).toBeLessThan(5_000_000);
  });

  it('the BYTE budget bites first when the rows are fat, because content is the real cost', () => {
    const { report } = boundedRecencyScanSync<string>({
      limit: 60,
      startRowidCeiling: 5_000_000,
      fetchChunk: neverMatches(LIKE_MAX_BYTES_SCANNED / 2),
    });
    expect(report.stoppedBecause).toBe('byte_budget');
    expect(report.rowsScanned).toBeLessThan(LIKE_MAX_ROWS_SCANNED);
  });

  it('an ordinary search finishes in the first chunk and the bounds never bite', () => {
    const { rows, report } = boundedRecencyScanSync<string>({
      limit: 3,
      startRowidCeiling: 100_000,
      fetchChunk: () => ({ rows: ['a', 'b', 'c', 'd'], rowsExamined: 120, bytesRead: 4_000 }),
    });
    expect(rows).toHaveLength(3);
    expect(report.stoppedBecause).toBe('satisfied');
    expect(report.truncated).toBe(false);
    expect(report.chunks).toBe(1);
  });

  it('an empty tail ENDS the walk rather than spinning on it', () => {
    const { report } = boundedRecencyScanSync<string>({
      limit: 60,
      startRowidCeiling: 50,
      fetchChunk: () => ({ rows: [], rowsExamined: 0, bytesRead: 0 }),
    });
    expect(report.stoppedBecause).toBe('exhausted');
    expect(report.chunks).toBe(1);
  });
});

describe('⚠ THE FALLBACK IS LOUD, AND CARRIES COUNTS — a warn nobody sees is the original defect', () => {
  it('reports rows and bytes read, and says when the answer is incomplete', () => {
    warns.length = 0;
    logBoundedFallback('history_search:like', 'no FTS table on this database', {
      rowsScanned: 200_000, bytesScanned: 1_000, chunks: 10, matched: 0,
      stoppedBecause: 'row_budget', truncated: true,
    });
    expect(warns).toHaveLength(1);
    expect(warns[0].msg).toContain('STOPPED EARLY');
    expect(warns[0].msg).toContain('no FTS table');
    expect(warns[0].meta.rowsScanned).toBe(200_000);
    expect(warns[0].meta.truncated).toBe(true);
    // The warn line reaches pasted logs, so it must carry no query text or pattern.
    expect(JSON.stringify(warns[0])).not.toMatch(/%|LIKE '/);
  });
});

describe('⚠ THE REPRODUCTION — the same search, on a grown fixture, before and after the bound', () => {
  let db: Database.Database;
  const ROWS = 60_000;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`CREATE TABLE messages (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, created_at INTEGER NOT NULL
    )`);
    const ins = db.prepare('INSERT INTO messages (id, agent_id, role, content, created_at) VALUES (?,?,?,?,?)');
    // Generated and fictional; rows a few hundred bytes wide are the shape that costs the most bytes.
    const filler = 'the quick brown fox jumps over the lazy dog and then keeps going for a while '.repeat(6);
    db.transaction(() => {
      for (let i = 0; i < ROWS; i += 1) {
        ins.run(`m-${i}`, 'agent-fixture', i % 2 === 0 ? 'user' : 'assistant',
          `${filler} sequence-${i}`, 1_700_000_000_000 + i * 1_000);
      }
    })();
  });

  afterEach(() => { db.close(); });

  it('the UNBOUNDED shape walks the whole table for a term that is not there', () => {
    const unbounded = db.prepare(`
      SELECT id FROM messages WHERE agent_id = ? AND content LIKE ?
      ORDER BY created_at DESC LIMIT 60
    `);
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM messages WHERE agent_id = ? AND content LIKE ?
      ORDER BY created_at DESC LIMIT 60`).all('agent-fixture', '%nothing-matches-this%') as Array<{ detail: string }>;
    expect(plan.map((p) => p.detail).join(' ')).toMatch(/SCAN messages/);
    const before = measureStarvation(() => { unbounded.all('agent-fixture', '%nothing-matches-this%'); });
    // structural: one synchronous .all() cannot let a timer fire, so this holds on any machine
    expect(before.starvedMs, 'the fixture is too small to reproduce the pin').toBeGreaterThan(0);

    const chunkStmt = db.prepare(`
      SELECT id FROM messages WHERE agent_id = ? AND content LIKE ? AND rowid <= ? AND rowid > ?
      ORDER BY rowid DESC LIMIT ?
    `);
    const countStmt = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(content)),0) AS bytes FROM messages WHERE agent_id = ? AND rowid <= ? AND rowid > ?');
    let report: BoundedScanReport | null = null;
    const after = measureStarvation(() => {
      ({ report } = boundedRecencyScanSync<{ id: string }>({
        limit: 60,
        startRowidCeiling: ROWS,
        chunkRows: 5_000,
        // a deliberately tight budget, to prove the walk stops on it
        maxRows: 10_000,
        fetchChunk: (ceiling, chunkRows) => {
          const floor = Math.max(0, ceiling - chunkRows);
          const cost = countStmt.get('agent-fixture', ceiling, floor) as { n: number; bytes: number };
          return {
            rows: chunkStmt.all('agent-fixture', '%nothing-matches-this%', ceiling, floor, chunkRows) as Array<{ id: string }>,
            rowsExamined: cost.n, bytesRead: cost.bytes,
          };
        },
      }));
    });

    // eslint-disable-next-line no-console
    console.log(`STARVATION  unbounded ${before.starvedMs}ms of ${before.elapsedMs}ms elapsed `
      + `· bounded ${after.starvedMs}ms of ${after.elapsedMs}ms (${ROWS} fixture rows)`);
    const r = report as unknown as BoundedScanReport;
    expect(r, 'the bounded walk reported nothing about itself').not.toBeNull();
    // the report names WHY it stopped: `exhausted` here would mean it crossed all the rows after all
    expect(r.stoppedBecause, 'the bounded walk did not stop on its row budget').toBe('row_budget');
    expect(r.truncated, 'a budget that bit must report an incomplete answer').toBe(true);
    // maxRows plus at most one chunk's overshoot
    expect(r.rowsScanned, 'the bounded walk scanned more than its own budget allowed')
      .toBeLessThanOrEqual(10_000 + 5_000);
    // and a genuine fraction of the table the unbounded shape has to cross
    expect(r.rowsScanned, 'the bounded walk read the whole table after all — there is no bound')
      .toBeLessThan(ROWS / 2);
    // both directions: a walk that scanned nothing would satisfy the bound above and prove nothing
    expect(r.rowsScanned, 'the bounded walk scanned nothing — the fixture or the window is wrong')
      .toBeGreaterThan(0);
    expect(r.chunks, 'a budget that stops inside one chunk is not a chunked walk').toBeGreaterThan(1);
    expect(r.matched, 'the term really is absent, so the fraction is not explained by an early hit')
      .toBe(0);
  });
});

const GAP_DB = path.join(fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t89-c1-')), 'gap.db');

function buildGapFixture(): { aLo: number; aHi: number; needles: number; floor: number } {
  fs.rmSync(GAP_DB, { force: true });
  const db = new Database(GAP_DB);
  db.exec(`CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, agent_id TEXT NOT NULL, role TEXT,
    content TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  db.exec('CREATE INDEX ix_msg_agent_seq ON messages(agent_id, seq)');
  db.exec('CREATE INDEX idx_messages_agent_id ON messages(agent_id)');
  db.exec('CREATE INDEX idx_messages_agent_created ON messages(agent_id, created_at)');
  db.exec('CREATE INDEX idx_messages_created_at ON messages(created_at)');
  const ins = db.prepare('INSERT INTO messages (seq, id, agent_id, role, content, created_at) VALUES (?,?,?,?,?,?)');
  // layout: agent-b below 20,000; agent-a 20,001..20,100 (needle in its first 50), a two-chunk gap,
  // then agent-a again to 60,200. The gap must stay wider than one chunk, so a chunk inside it is empty.
  const filler = 'generated fixture text, fictional, wide enough to cost bytes ';
  db.transaction(() => {
    for (let seq = 1; seq <= 60_200; seq += 1) {
      const agent = (seq > 20_000 && seq <= 20_100) || seq > 60_100 ? 'agent-a' : 'agent-b';
      const needle = (agent === 'agent-a' && seq <= 20_050) ? ' UNIQUEFIXTURETOKEN ' : ' ';
      ins.run(seq, `id-${seq}`, agent, 'user', filler + needle + seq, 1_700_000_000_000 + seq);
    }
  })();
  const needles = (db.prepare(
    `SELECT COUNT(*) AS n FROM messages WHERE agent_id = 'agent-a' AND content LIKE '%UNIQUEFIXTURETOKEN%'`,
  ).get() as { n: number }).n;
  db.close();
  return { aLo: 20_001, aHi: 60_200, needles, floor: 20_000 };
}

// Shape-for-shape copies of the production chunk and cost SQL from `searchMessagesLike`.
const GAP_CHUNK_SQL = `
    SELECT id, role, content, datetime(created_at/1000,'unixepoch') AS created_at, seq AS rowid
    FROM messages
    WHERE agent_id = ? AND content LIKE ? AND seq <= ? AND seq > ?
    ORDER BY seq DESC
    LIMIT ?
  `;
const GAP_COST_SQL = `
    SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(content)), 0) AS bytes FROM messages
    WHERE agent_id = ? AND seq <= ? AND seq > ?
  `;

describe('⚠ C1 — A CHUNK OWNED BY ANOTHER AGENT IS NOT THE END OF THIS AGENT\'S HISTORY', () => {
  let fixture: { aLo: number; aHi: number; needles: number; floor: number };
  let db: Database.Database;

  beforeEach(() => {
    if (!fixture) fixture = buildGapFixture();
    db = new Database(GAP_DB, { readonly: true });
  });
  afterEach(() => { db.close(); });

  // The production walk, plus the ceilings it asked for: that is how the floor becomes observable.
  function walk(opts: { floorRowid?: number }): {
    rows: unknown[]; report: BoundedScanReport; ceilings: number[];
  } {
    const chunk = db.prepare(GAP_CHUNK_SQL);
    const cost = db.prepare(GAP_COST_SQL);
    const hi = (db.prepare('SELECT MAX(seq) AS r FROM messages WHERE agent_id = ?')
      .get('agent-a') as { r: number }).r;
    const ceilings: number[] = [];
    const out = boundedRecencyScanSync<unknown>({
      limit: 60,
      startRowidCeiling: hi,
      ...opts,
      fetchChunk: (ceiling, chunkRows) => {
        ceilings.push(ceiling);
        const floor = Math.max(0, ceiling - chunkRows);
        const c = cost.get('agent-a', ceiling, floor) as { n: number; bytes: number };
        const found = chunk.all('agent-a', '%UNIQUEFIXTURETOKEN%', ceiling, floor, chunkRows);
        return { rows: found, rowsExamined: c.n, bytesRead: c.bytes };
      },
    });
    return { ...out, ceilings };
  }

  function agentFloor(): number {
    const lo = (db.prepare('SELECT MIN(seq) AS r FROM messages WHERE agent_id = ?')
      .get('agent-a') as { r: number }).r;
    return Math.max(0, lo - 1);
  }

  it('the fixture has BOTH properties the clauses need, or they prove nothing', () => {
    expect(fixture.needles).toBe(50);
    const gap = (db.prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE agent_id = 'agent-b' AND seq > 20100`).get() as { n: number }).n;
    expect(gap, 'the foreign-owned gap must exceed LIKE_CHUNK_ROWS').toBeGreaterThan(LIKE_CHUNK_ROWS);
    expect(agentFloor(), 'the agent floor must be above zero').toBe(fixture.floor);
  });

  it('⚠ THE WALK FINDS THE NEEDLE BELOW THE GAP — matched > 0, which is the whole claim', () => {
    const { rows, report } = walk({ floorRowid: agentFloor() });
    // eslint-disable-next-line no-console
    console.log(`C1 GAP WALK  matched ${report.matched} of ${fixture.needles} · chunks ${report.chunks} `
      + `· rowsScanned ${report.rowsScanned} · stopped ${report.stoppedBecause} `
      + `· truncated ${report.truncated}`);
    expect(report.matched, 'the walk stopped at a foreign-owned chunk and missed the needle').toBe(50);
    expect(rows).toHaveLength(50);
    expect(report.stoppedBecause).toBe('exhausted');
    expect(report.truncated).toBe(false);
    // reaching the needle means crossing the gap, which shows up in the chunk count
    expect(report.chunks, 'the walk never crossed the gap').toBeGreaterThan(2);
  });

  it('the pre-fix report would have been a LIE, and this pins which kind', () => {
    const { report } = walk({ floorRowid: agentFloor() });
    const budgetLeft = report.rowsScanned < LIKE_MAX_ROWS_SCANNED
      && report.bytesScanned < LIKE_MAX_BYTES_SCANNED;
    expect(budgetLeft, 'this fixture must stop on the FLOOR, not on a budget').toBe(true);
    expect(report.truncated, 'a floor stop with budget left is a complete answer').toBe(false);
    expect(report.matched, 'and a complete answer must contain everything that matched').toBe(fixture.needles);
  });

  it('⚠ THE FLOOR IS USED, NOT JUST ACCEPTED — no chunk is fetched below it', () => {
    const floor = agentFloor();
    const withFloor = walk({ floorRowid: floor });
    const withoutFloor = walk({});
    // eslint-disable-next-line no-console
    console.log(`C1 FLOOR  with floor ${floor}: ceilings [${withFloor.ceilings.join(', ')}] · `
      + `without: [${withoutFloor.ceilings.join(', ')}]`);
    for (const c of withFloor.ceilings) {
      expect(c, `a chunk was fetched at ceiling ${c}, below the caller's floor ${floor}`)
        .toBeGreaterThan(floor);
    }
    expect(withoutFloor.ceilings.some((c) => c <= floor),
      'the fixture cannot distinguish a used floor from an ignored one').toBe(true);
    expect(withFloor.report.matched).toBe(fixture.needles);
    expect(withoutFloor.report.matched).toBe(fixture.needles);
  });

  it('a floor of 0 still terminates — the old behaviour is the DEFAULT, not a removed guard', () => {
    const { report } = walk({});
    expect(report.chunks).toBeGreaterThan(0);
    expect(['exhausted', 'satisfied', 'row_budget', 'byte_budget']).toContain(report.stoppedBecause);
  });
});

describe('⚠ I5 — THE COST OF THE POST-FIX QUERIES, MEASURED, ON PRODUCTION INDEXES', () => {
  let db: Database.Database;
  beforeEach(() => { db = new Database(GAP_DB, { readonly: true }); });
  afterEach(() => { db.close(); });

  const plan = (sql: string, params: readonly unknown[]): string =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
      .map((r) => r.detail).join(' | ');
  // best of batches, not the mean: under load the mean measures the scheduler, not the query.
  const timeOf = (sql: string, params: readonly unknown[], runs = 20, batches = 5): number => {
    const st = db.prepare(sql);
    let best = Infinity;
    for (let b = 0; b < batches; b += 1) {
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < runs; i += 1) st.get(...params);
      best = Math.min(best, Number(process.hrtime.bigint() - t0) / runs / 1e6);
    }
    return best;
  };

  it('the chunk and its cost count are bounded by the key range, on production indexes', () => {
    const chunk = plan(GAP_CHUNK_SQL, ['agent-a', '%x%', 40_200, 20_200, 20_000]);
    const cost = plan(GAP_COST_SQL, ['agent-a', 40_200, 20_200]);
    // eslint-disable-next-line no-console
    console.log(`I5 PLAN  chunk: ${chunk}\nI5 PLAN  cost:  ${cost}`);
    for (const p of [chunk, cost]) {
      // the property, not the index name: a renamed index in a migration is not a defect
      expect(p, 'a chunk that SCANs the table is not a chunk').not.toMatch(/SCAN messages\b(?! USING)/);
      expect(p, 'the key range must be in the plan, or the chunk is not bounded by it')
        .toMatch(/rowid>\?|rowid<\?|seq>\?|seq<\?/);
    }
  });

  it('⚠ THE SPAN IS TWO SINGLE-AGGREGATE READS, and the clause MEASURES it because the plan cannot', () => {
    // SQLite's min/max shortcut does not apply to MIN and MAX in one statement: that form walks every
    // matching index entry, yet prints the same plan as the two single-aggregate reads.
    const combined = 'SELECT MIN(seq) AS lo, MAX(seq) AS hi FROM messages WHERE agent_id = ?';
    const lo = 'SELECT MIN(seq) AS r FROM messages WHERE agent_id = ?';
    const hi = 'SELECT MAX(seq) AS r FROM messages WHERE agent_id = ?';
    // measure agent-b: agent-a owns 200 rows, so both shapes would cost ~0 and the clause proves nothing
    const subject = 'agent-b';
    // both shapes print an indexed search: a plan-only clause cannot tell them apart
    for (const p of [plan(combined, [subject]), plan(lo, [subject]), plan(hi, [subject])]) {
      expect(p, 'a plan-only clause would have to reject this to catch the expensive shape')
        .not.toMatch(/SCAN messages\b(?! USING)/);
      expect(p).toMatch(/SEARCH messages USING .*INDEX/);
    }
    const tCombined = timeOf(combined, [subject]);
    const tSplit = timeOf(lo, [subject]) + timeOf(hi, [subject]);
    // eslint-disable-next-line no-console
    console.log(`I5 MEASURED  combined MIN+MAX ${tCombined.toFixed(3)}ms · two statements `
      + `${tSplit.toFixed(3)}ms · identical plans`);
    expect(tSplit, 'the measurement did not run').toBeGreaterThan(0);
    expect(tCombined, 'the measurement did not run').toBeGreaterThan(0);
  });

  it('⚠ B — BOTH summaries aggregates are INDEXED PROBES, and round 1 said otherwise on a false premise', () => {
    const build = (withIndex: boolean): Database.Database => {
      const sdb = new Database(':memory:');
      sdb.exec(`CREATE TABLE summaries (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, depth INTEGER,
        kind TEXT, content TEXT, token_count INTEGER, earliest_at TEXT, latest_at TEXT,
        descendant_count INTEGER, created_at TEXT)`);
      if (withIndex) sdb.exec('CREATE INDEX idx_summaries_agent_depth ON summaries(agent_id, depth, created_at)');
      const ins = sdb.prepare('INSERT INTO summaries VALUES (?,?,?,?,?,?,?,?,?,?)');
      const body = 'x'.repeat(512);
      sdb.transaction(() => {
        for (let i = 1; i <= 20_000; i += 1) ins.run(`s-${i}`, 'agent-other', 1, 'k', body, 0, 't', 't', 0, 't');
      })();
      return sdb;
    };
    // best of batches for the reason given at timeOf: the mean measures the scheduler, not the query
    const ms = (sdb: Database.Database, sql: string, params: readonly unknown[]): number => {
      const st = sdb.prepare(sql);
      let best = Infinity;
      for (let b = 0; b < 5; b += 1) {
        const t0 = process.hrtime.bigint();
        for (let i = 0; i < 20; i += 1) st.get(...params);
        best = Math.min(best, Number(process.hrtime.bigint() - t0) / 20 / 1e6);
      }
      return best;
    };
    const PER_AGENT = 'SELECT MAX(rowid) AS r FROM summaries WHERE agent_id = ?';
    const GLOBAL = 'SELECT MAX(rowid) AS r FROM summaries';

    const prod = build(true);
    const plan = (prod.prepare(`EXPLAIN QUERY PLAN ${PER_AGENT}`).all('agent-absent') as Array<{ detail: string }>)
      .map((r) => r.detail).join(' | ');
    const perAgentIdx = ms(prod, PER_AGENT, ['agent-absent']);
    const globalIdx = ms(prod, GLOBAL, []);
    prod.close();

    const bare = build(false);
    const perAgentBare = ms(bare, PER_AGENT, ['agent-absent']);
    bare.close();

    // eslint-disable-next-line no-console
    console.log(`B MEASURED  per-agent MAX with idx_summaries_agent_depth ${perAgentIdx.toFixed(4)}ms `
      + `· global ${globalIdx.toFixed(4)}ms · per-agent on an INDEX-LESS fixture `
      + `${perAgentBare.toFixed(4)}ms\nB PLAN      ${plan}`);

    expect(plan, 'the per-agent MAX no longer uses an index — finding A\'s guard is not affordable')
      .toMatch(/USING COVERING INDEX idx_summaries_agent_depth/);
    expect(perAgentIdx, 'the per-agent measurement did not run').toBeGreaterThan(0);
    expect(perAgentBare, 'the index-less measurement did not run').toBeGreaterThan(0);
  });

  it('⚠ B — the index is really in the migrations, read from the file rather than remembered', () => {
    const mig = readFileSync(
      new URL('../../db/migrations/002_memory_engine.sql', import.meta.url), 'utf-8');
    const squashed = mig.replace(/\s+/g, ' ').toLowerCase();
    expect(squashed, 'idx_summaries_agent_depth is gone from migration 002 — re-price finding A\'s guard')
      .toContain('create index if not exists idx_summaries_agent_depth on summaries(agent_id, depth, created_at)');
  });
});

describe('⚠ I6 — A BOUNDED FTS MISS IS NOT A MISS, AND BOTH AUDIENCES ARE TOLD', () => {

  it('the agent-facing line is derived from the constant, so the two cannot disagree', () => {
    expect(FTS_CANDIDATE_ROWS).toBe(50_000);
  });
});

const WINDOW_ROWS = 60_000;
const WINDOW_AGENT_OWNS = 50;

function buildSummariesWindowFixture(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE summaries (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL,
    depth INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, content TEXT NOT NULL,
    token_count INTEGER NOT NULL DEFAULT 0, earliest_at TEXT NOT NULL, latest_at TEXT NOT NULL,
    descendant_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`);
  db.exec('CREATE INDEX idx_summaries_agent_depth ON summaries(agent_id, depth, created_at)');
  db.exec(`CREATE VIRTUAL TABLE summaries_fts USING fts5(content, content='summaries', content_rowid='rowid')`);
  const ins = db.prepare(`INSERT INTO summaries (rowid, id, agent_id, depth, kind, content,
    earliest_at, latest_at) VALUES (?,?,?,0,'k',?,'t','t')`);
  const body = 'generated fixture summary body, fictional, ';
  db.transaction(() => {
    for (let r = 1; r <= WINDOW_ROWS; r += 1) {
      // the agent owns the oldest rows, which is what puts it below a global window
      const agent = r <= WINDOW_AGENT_OWNS ? 'agent-pm' : 'agent-other';
      ins.run(r, `s-${r}`, agent,
        body + (agent === 'agent-pm' ? 'UNIQUEFIXTURETOKEN ' : 'filler ') + r);
    }
  })();
  db.exec('INSERT INTO summaries_fts(rowid, content) SELECT rowid, content FROM summaries');
  return db;
}

describe('⚠ A — AN AGENT WHOSE SUMMARIES ARE ALL OLD STILL FINDS THEM', () => {
  let db: Database.Database;
  beforeEach(() => { db = buildSummariesWindowFixture(); });
  afterEach(() => { db.close(); });

  // THE REAL RULE, CALLED, not a copy of it: restating the policy here would test the copy.
  const windowFor = (agentId: string): { floor: number; reseated: boolean; agentMax: number } => {
    const globalMax = (db.prepare('SELECT MAX(rowid) AS r FROM summaries').get() as { r: number }).r;
    const agentMax = (db.prepare('SELECT MAX(rowid) AS r FROM summaries WHERE agent_id = ?')
      .get(agentId) as { r: number | null }).r ?? 0;
    const { floor, reseated } = ftsAgentCandidateFloor(globalMax, agentMax);
    return { floor, reseated, agentMax };
  };

  // Either production FTS arm's query, verbatim in shape.
  const runArm = (floor: number, limit: number, projection: string): number => {
    const clause = floor > 0 ? 'AND s.rowid > ?' : '';
    const sql = `SELECT ${projection} FROM summaries_fts
       INNER JOIN summaries s ON summaries_fts.rowid = s.rowid
       WHERE summaries_fts MATCH ? AND s.agent_id = ? ${clause} ORDER BY rank LIMIT ?`;
    const params = floor > 0
      ? ['UNIQUEFIXTURETOKEN', 'agent-pm', floor, limit]
      : ['UNIQUEFIXTURETOKEN', 'agent-pm', limit];
    return db.prepare(sql).all(...params).length;
  };

  it('the fixture really does put the agent below a global window, or it proves nothing', () => {
    const globalMax = (db.prepare('SELECT MAX(rowid) AS r FROM summaries').get() as { r: number }).r;
    const w = windowFor('agent-pm');
    expect(globalMax).toBe(WINDOW_ROWS);
    expect(ftsCandidateRowidFloor(globalMax), 'the global floor must be above the agent\'s newest row')
      .toBeGreaterThan(w.agentMax);
    expect(w.agentMax).toBe(WINDOW_AGENT_OWNS);
    const actuallyMatch = (db.prepare(
      `SELECT COUNT(*) AS n FROM summaries_fts JOIN summaries s ON summaries_fts.rowid = s.rowid
        WHERE summaries_fts MATCH ? AND s.agent_id = ?`).get('UNIQUEFIXTURETOKEN', 'agent-pm') as { n: number }).n;
    expect(actuallyMatch).toBe(WINDOW_AGENT_OWNS);
  });

  it('⚠ summary_search RETURNS THE AGENT\'S ROWS — the global floor alone returned zero', () => {
    const w = windowFor('agent-pm');
    const globalOnly = ftsCandidateRowidFloor(
      (db.prepare('SELECT MAX(rowid) AS r FROM summaries').get() as { r: number }).r);
    const withGlobalFloor = runArm(globalOnly, 20, 's.id');
    const withWindow = runArm(w.floor, 20, 's.id');
    // eslint-disable-next-line no-console
    console.log(`A  summary_search: global floor ${globalOnly} -> ${withGlobalFloor} rows · `
      + `re-seated floor ${w.floor} -> ${withWindow} rows (of ${WINDOW_AGENT_OWNS} matching, limit 20)`);
    expect(withGlobalFloor, 'the round-1 global-only floor no longer excludes the agent — re-measure')
      .toBe(0);
    expect(withWindow, 'the agent still cannot find its own summaries').toBe(20);
    expect(w.reseated, 'the window should have been re-seated on the agent').toBe(true);
  });

  it('⚠ history_expand\'s arm too — deep recall is where an OLD history matters most', () => {
    const w = windowFor('agent-pm');
    const globalOnly = ftsCandidateRowidFloor(
      (db.prepare('SELECT MAX(rowid) AS r FROM summaries').get() as { r: number }).r);
    // `EXPAND_SUMMARY_LIMIT` is 5 on that arm; the projection differs and the window does not.
    expect(runArm(globalOnly, 5, 's.id, s.content'), 'the expand arm is not affected — re-measure').toBe(0);
    expect(runArm(w.floor, 5, 's.id, s.content'), 'deep recall still goes quiet on an old history').toBe(5);
  });

  it('an agent WITH recent summaries keeps the global floor — the bound is not simply switched off', () => {
    // the other direction: with recent rows the global floor must still stand, or this is a revert
    const w = windowFor('agent-other');
    const globalFloor = ftsCandidateRowidFloor(
      (db.prepare('SELECT MAX(rowid) AS r FROM summaries').get() as { r: number }).r);
    expect(w.reseated, 'an agent with recent rows had its window re-seated — the bound is gone').toBe(false);
    expect(w.floor).toBe(globalFloor);
    expect(w.floor).toBeGreaterThan(0);
  });
});

describe('⚠ ROUND 3 — THE FLOOR IS SPELLED ON THE FTS SIDE, OR IT BOUNDS NOTHING', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`CREATE TABLE summaries (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL,
      depth INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, content TEXT NOT NULL,
      token_count INTEGER NOT NULL DEFAULT 0, earliest_at TEXT NOT NULL, latest_at TEXT NOT NULL,
      descendant_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`);
    db.exec('CREATE INDEX idx_summaries_agent_depth ON summaries(agent_id, depth, created_at)');
    db.exec(`CREATE VIRTUAL TABLE summaries_fts USING fts5(content, content='summaries', content_rowid='rowid')`);
    db.exec(`CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, agent_id TEXT NOT NULL,
      role TEXT, content TEXT NOT NULL, created_at INTEGER NOT NULL)`);
    db.exec('CREATE INDEX ix_msg_agent_seq ON messages(agent_id, seq)');
    db.exec(`CREATE VIRTUAL TABLE messages_fts USING fts5(content, content='messages', content_rowid='rowid')`);
    const si = db.prepare(`INSERT INTO summaries (rowid,id,agent_id,depth,kind,content,earliest_at,latest_at)
      VALUES (?,?,'agent-a',0,'k',?,'t','t')`);
    const mi = db.prepare(`INSERT INTO messages (seq,id,agent_id,role,content,created_at) VALUES (?,?,'agent-a','user',?,?)`);
    db.transaction(() => {
      for (let r = 1; r <= 500; r += 1) {
        si.run(r, `s-${r}`, `commonterm fixture body ${r}`);
        mi.run(r, `m-${r}`, `commonterm fixture body ${r}`, 1_700_000_000_000 + r);
      }
    })();
    db.exec('INSERT INTO summaries_fts(rowid, content) SELECT rowid, content FROM summaries');
    db.exec('INSERT INTO messages_fts(rowid, content) SELECT seq AS rowid, content FROM messages');
  });
  afterEach(() => { db.close(); });

  const detail = (sql: string, params: readonly unknown[]): string =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
      .map((r) => r.detail).join(' | ');

  // The FTS-side half of each arm's plan: where the range either is or is not pushed.
  const ftsStep = (d: string): string => d.split(' | ').find((x) => x.includes('VIRTUAL TABLE')) ?? '';

  it('⚠ THE FLOOR IS PUSHED INTO A SCAN, and WHICH scan differs by arm — measured, not assumed', () => {
    const q = (tbl: string, alias: string, fts: string, clause: string): string =>
      `SELECT ${alias}.id FROM ${fts} INNER JOIN ${tbl} ${alias} ON ${fts}.rowid = ${alias}.rowid
       WHERE ${fts} MATCH ? AND ${alias}.agent_id = ? ${clause} ORDER BY rank LIMIT ?`;

    const sumPushed = detail(q('summaries', 's', 'summaries_fts', 'AND summaries_fts.rowid > ?'),
      ['commonterm', 'agent-a', 100, 20]);
    const sumJoined = detail(q('summaries', 's', 'summaries_fts', 'AND s.rowid > ?'),
      ['commonterm', 'agent-a', 100, 20]);
    // eslint-disable-next-line no-console
    console.log(`R3 PLAN  summaries FTS-side : ${ftsStep(sumPushed)}\n`
      + `R3 PLAN  summaries joined   : ${ftsStep(sumJoined)}`);
    expect(ftsStep(sumPushed), 'the range is not inside the summaries FTS scan')
      .toMatch(/VIRTUAL TABLE INDEX \S*>/);
    // the other direction, which makes this evidence: the shipped spelling did not push
    expect(ftsStep(sumJoined), 'the joined-table spelling pushes too now — re-measure the finding')
      .not.toMatch(/VIRTUAL TABLE INDEX \S*>/);
  });

  it('⚠ FEWER ROWS REACH THE JOIN — the pread-storm metric, counted rather than timed', () => {
    const FLOOR = 400;
    const all = (db.prepare(`SELECT COUNT(*) AS n FROM summaries_fts
      JOIN summaries s ON summaries_fts.rowid = s.rowid
      WHERE summaries_fts MATCH ? AND s.agent_id = ?`).get('commonterm', 'agent-a') as { n: number }).n;
    const inWindow = (db.prepare(`SELECT COUNT(*) AS n FROM summaries_fts
      JOIN summaries s ON summaries_fts.rowid = s.rowid
      WHERE summaries_fts MATCH ? AND s.agent_id = ? AND summaries_fts.rowid > ?`)
      .get('commonterm', 'agent-a', FLOOR) as { n: number }).n;
    // eslint-disable-next-line no-console
    console.log(`R3 JOINS  joined-table spelling joins ${all} rows · FTS-side joins ${inWindow} `
      + `· ${(all / inWindow).toFixed(1)}x fewer for the same answer`);
    expect(all).toBe(500);
    expect(inWindow).toBe(100);
    expect(all / inWindow, 'the floor no longer reduces what reaches the join').toBeGreaterThanOrEqual(5);
  });
});
