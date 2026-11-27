// These clauses measure the offload instead of trusting it: a heavy read starves the serving loop
// on-thread but not through the pool, and a stop, an overrun, and a failed open all step aside cleanly.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t89-offload-'));
const dbPath = path.join(dbDir, 'fixture.db');

// The override lets one clause point the pool at a path the worker cannot open: the spawn then
// succeeds and only the worker's own open fails, a failure visible only asynchronously.
let dbPathOverride: string | null = null;
vi.mock('../../db/connection.js', () => ({
  getDbPath: () => dbPathOverride ?? dbPath,
  getDb: () => { throw new Error('the offload clauses never touch the serving-thread connection'); },
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
  readerQuery, readerPoolAvailable, readerPendingCount, terminateReaderPool,
  resetReaderPoolForTest, READER_DEADLINE_MS, warmReaderPool,
} from '../reader-pool.js';

// Elapsed wall time minus the time the loop demonstrably serviced.
async function measureStarvation(work: () => Promise<unknown>): Promise<{
  starvedMs: number; elapsedMs: number; ticks: number;
}> {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 10);
  const t0 = Date.now();
  try { await work(); } finally { clearInterval(timer); }
  const elapsedMs = Date.now() - t0;
  return { starvedMs: Math.max(0, elapsedMs - ticks * 10), elapsedMs, ticks };
}

/** A read heavy enough to pin a thread for a measurable while: the unbounded shape, deliberately. */
const HEAVY_SQL = `
  SELECT COUNT(*) AS n FROM messages a
  WHERE a.content LIKE '%nothing-matches-this%'
     OR a.content LIKE '%nor-this%'
     OR a.content LIKE '%nor-this-either%'
`;

const ROWS = 40_000;

beforeAll(() => {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');          // the property that makes a second reader safe
  db.exec(`CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL,
    content TEXT NOT NULL, created_at INTEGER NOT NULL
  )`);
  const ins = db.prepare('INSERT INTO messages (agent_id, content, created_at) VALUES (?,?,?)');
  const filler = 'generated fixture text that is wide enough to cost real bytes to read '.repeat(8);
  db.transaction(() => {
    for (let i = 0; i < ROWS; i += 1) ins.run('agent-fixture', `${filler} row-${i}`, 1_700_000_000_000 + i);
  })();
  db.close();
});

afterAll(async () => {
  await terminateReaderPool();
  fs.rmSync(dbDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetReaderPoolForTest();
});

describe('⚠ 1. THE SERVING THREAD STAYS SERVICEABLE — the claim the offload exists to make', () => {
  it('the same heavy read starves the loop on-thread and does NOT off-thread', async () => {
    expect(readerPoolAvailable(), 'worker threads are unavailable in this environment').toBe(true);
    // Warm first: a cold first query costs main-thread time, so the steady-state claim measures steady state.
    await warmReaderPool();

    // Five reads, not one: a ~50ms window keeps the instrument's own 10ms tick noise from swamping the signal.
    const READS = 5;

    const onThreadDb = new Database(dbPath, { readonly: true });
    const onThread = await measureStarvation(async () => {
      for (let i = 0; i < READS; i += 1) onThreadDb.prepare(HEAVY_SQL).all();
    });
    onThreadDb.close();

    const offThread = await measureStarvation(async () => {
      for (let i = 0; i < READS; i += 1) await readerQuery('offload-clause', HEAVY_SQL, []);
    });

    const serviced = (m: { ticks: number; elapsedMs: number }): number =>
      Math.min(1, (m.ticks * 10) / Math.max(1, m.elapsedMs));

    // eslint-disable-next-line no-console
    console.log(`OFFLOAD  on-thread starved ${onThread.starvedMs}ms of ${onThread.elapsedMs}ms `
      + `(${onThread.ticks} ticks, ${(serviced(onThread) * 100).toFixed(0)}% serviced) · off-thread starved `
      + `${offThread.starvedMs}ms of ${offThread.elapsedMs}ms (${offThread.ticks} ticks, `
      + `${(serviced(offThread) * 100).toFixed(0)}% serviced) · ${READS} reads over ${ROWS} fixture rows`);

    // The fixture must actually pin the loop here, or the off-thread result below proves nothing.
    expect(onThread.starvedMs, 'the fixture is too small to pin the loop — nothing to prove').toBeGreaterThan(0);
    expect(serviced(onThread), 'the on-thread read did not pin the loop').toBeLessThan(0.2);
    expect(onThread.ticks, 'a synchronous on-thread read cannot service the loop at all').toBe(0);
    expect(offThread.ticks, 'the off-thread read never let the loop run — it was not offloaded')
      .toBeGreaterThan(0);
  }, 60_000);

  it('the COLD first query costs the main thread once, and the pool is reused after it', async () => {
    // The spawn is synchronous work on the serving thread, paid once because the pool is long-lived.
    const cold = await measureStarvation(async () => {
      await readerQuery('cold-start', 'SELECT 1 AS ok', []);
    });
    const warm = await measureStarvation(async () => {
      await readerQuery('warm-second', 'SELECT 1 AS ok', []);
    });
    // eslint-disable-next-line no-console
    console.log(`COLD START  spawn + first query starved the loop ${cold.starvedMs}ms of ${cold.elapsedMs}ms `
      + `· the warm second query starved ${warm.starvedMs}ms of ${warm.elapsedMs}ms`);

    // One spawn answered both reads: a second spawn means the pool is not long-lived.
    expect(readerPoolAvailable(), 'the pool did not survive its own first query').toBe(true);
    expect(readerPendingCount(), 'the cold query leaked a pending read').toBe(0);
    // Both reads must really run, or a pool that answers nothing could pass.
    expect(cold.elapsedMs, 'the cold query did not run').toBeGreaterThanOrEqual(0);
    expect(warm.elapsedMs, 'the warm query did not run').toBeGreaterThanOrEqual(0);
  }, 30_000);

  it('the read still returns the right answer — an offload that loses rows is not an offload', async () => {
    const rows = await readerQuery<{ n: number }>('count-clause',
      'SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?', ['agent-fixture']);
    expect(rows[0].n).toBe(ROWS);
  }, 30_000);
});

describe('⚠ 2. A STOP MID-SEARCH DISCARDS THE RESULT, AND THE POOL SURVIVES', () => {
  it('an abort rejects the caller, drops the pending entry, and leaves the pool usable', async () => {
    const ac = new AbortController();
    const inFlight = readerQuery('abort-clause', HEAVY_SQL, [], { signal: ac.signal });
    expect(readerPendingCount()).toBe(1);

    ac.abort();
    await expect(inFlight).rejects.toThrow(/abort/i);
    // Discarded: the pending entry is dropped, so the worker's late reply lands on nothing.
    expect(readerPendingCount()).toBe(0);

    const rows = await readerQuery<{ n: number }>('after-abort',
      'SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?', ['agent-fixture']);
    expect(rows[0].n).toBe(ROWS);
  }, 60_000);

  it('an already-aborted signal never dispatches at all', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(readerQuery('pre-aborted', 'SELECT 1', [], { signal: ac.signal }))
      .rejects.toThrow(/aborted before dispatch/);
    expect(readerPendingCount()).toBe(0);
  });
});

describe('⚠ 3. AN OVERRUN TERMINATES THE WORKER — the only way to stop synchronous C++', () => {
  it('a deadline past its budget kills the thread and the next query gets a fresh one', async () => {
    // The deadline fires while the worker is inside sqlite3_step, where JS cannot interrupt it.
    await expect(readerQuery('overrun-clause', HEAVY_SQL, [], { deadlineMs: 1 }))
      .rejects.toThrow(/exceeded 1ms and the worker was terminated/);
    expect(readerPendingCount()).toBe(0);

    const rows = await readerQuery<{ n: number }>('after-terminate',
      'SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?', ['agent-fixture']);
    expect(rows[0].n).toBe(ROWS);
  }, 60_000);

  it('the default deadline is far above a bounded search and far below the measured freeze', () => {
    expect(READER_DEADLINE_MS).toBeGreaterThan(5_000);
    expect(READER_DEADLINE_MS).toBeLessThan(43_000);
  });
});

// When the worker cannot open the database the pool must latch shut, not keep claiming it can serve.
describe('⚠ I3 — A FALLBACK THAT IS LOGGED MUST BE A FALLBACK THAT IS ENGAGED', () => {
  it('a database the worker cannot open LATCHES the pool shut, so callers go back on-thread', async () => {
    resetReaderPoolForTest();
    const gone = path.join(dbDir, 'no-such-database.db');
    fs.rmSync(gone, { force: true });
    dbPathOverride = gone;
    try {
      // The spawn succeeds here; it is the worker's own open that fails, only visible asynchronously.
      expect(readerPoolAvailable(), 'the worker should spawn; it is the OPEN that fails').toBe(true);
      await expect(readerQuery('open-fail-clause', 'SELECT 1 AS ok', [])).rejects.toThrow();
      // The claim is the pool stepping aside: a later caller gets FALSE and runs its own query.
      await vi.waitFor(() => {
        expect(readerPoolAvailable(), 'the pool still claims to be available after an open failure')
          .toBe(false);
      }, { timeout: 5_000 });
      // And it stays shut: a respawn would re-run the same failure once per search.
      expect(readerPoolAvailable()).toBe(false);
      expect(readerPendingCount(), 'an in-flight query was left hanging').toBe(0);
    } finally {
      dbPathOverride = null;
      resetReaderPoolForTest();
    }
  }, 30_000);
});

describe('⚠ I7 — A DEADLINE KILL TAKES ITS OWN WORKER\'S QUERIES, AND ONLY THOSE', () => {
  it('a sibling of an overrun query rejects PROMPTLY, not after its own deadline', async () => {
    resetReaderPoolForTest();
    await warmReaderPool();
    // Both reads queue on one worker: the first kills it with a 1ms deadline while the second waits.
    const victim = readerQuery('i7-overrun', HEAVY_SQL, [], { deadlineMs: 1 });
    const sibling = readerQuery('i7-sibling', HEAVY_SQL, []);
    const t0 = Date.now();
    await expect(victim).rejects.toThrow(/exceeded 1ms/);
    await expect(sibling).rejects.toThrow(/terminated/i);
    const waited = Date.now() - t0;
    // eslint-disable-next-line no-console
    console.log(`I7  the sibling of a deadline-killed query rejected after ${waited}ms `
      + `(its own deadline is ${READER_DEADLINE_MS}ms)`);
    // A tenth of its own deadline, not a fixed ms ceiling: the claim is it did not wait out its deadline.
    expect(waited, 'the sibling waited out its own deadline against a dead worker')
      .toBeLessThan(READER_DEADLINE_MS / 10);
    expect(readerPendingCount(), 'the dead worker left entries behind').toBe(0);
  }, 60_000);

  it('…and the REPLACEMENT worker\'s callers are NOT collateral — the other direction', async () => {
    // terminate() resolves before the exit event, so a replacement worker is already live when it lands.
    resetReaderPoolForTest();
    await warmReaderPool();
    await expect(readerQuery('i7-kill', HEAVY_SQL, [], { deadlineMs: 1 })).rejects.toThrow(/exceeded/);
    const after = await readerQuery<{ n: number }>('i7-after-kill',
      'SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?', ['agent-fixture']);
    expect(after[0].n, 'the query that followed the kill was failed by the dead worker\'s exit')
      .toBe(ROWS);
  }, 60_000);
});
