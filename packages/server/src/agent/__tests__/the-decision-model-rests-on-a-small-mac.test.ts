// On a Mac of 16 GB or less the decision model leaves Ollama after 30 minutes without a question. The next question
// loads it once and is answered. A stand-in for Ollama on a loopback port; its minute and the Dojo's are 40 ms (200 where
// the last minutes count), loads run in real time. A rule that is used in place of an answer says "no"; the model says "yes".
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import os from 'node:os';

const cur = vi.hoisted(() => ({ db: null as unknown as import('better-sqlite3').Database }));
vi.mock('../../db/connection.js', () => ({ getDb: () => cur.db, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import '../decision-ask.js';
import { __forgetResidencyForTests } from '../decide.js';
import { deliverableJudged } from '../v2/classifiers/inbound-routing.js';
import { abortInFlight } from '../shared-state.js';
import { StandIn } from './ollama-stand-in.js';
import { seed, DECIDER, sleep } from './w-harness.js';

const now = Date.now.bind(Date), t0 = now();
let o: StandIn, minute: number;
const ask = (agent = 'a1') => deliverableJudged(agent, 'Here is the finished report.', false);
const minutes = (n: number) => sleep(n * minute);
const loads = () => o.loads[DECIDER] ?? 0;
const mac = (gib: number) => vi.spyOn(os, 'totalmem').mockReturnValue(gib * 2 ** 30);

async function up(minuteMs = 40): Promise<void> {
  minute = minuteMs; cur.db = new Database(':memory:'); runMigrations(cur.db);
  for (let port = 47100; ; port++) {
    o = new StandIn({ [DECIDER]: { bytes: 4e9, loadMs: 20, runMs: 5 } }, Infinity, minute);
    try { await o.start(port); break; } catch (err) { if (port === 47199) throw err; }
  }
  seed(cur.db, o.url); __forgetResidencyForTests(); mac(16);
  vi.spyOn(Date, 'now').mockImplementation(() => t0 + (now() - t0) * (60_000 / minute));
}
afterEach(async () => { vi.restoreAllMocks(); await o.stop(); cur.db.close(); });

describe('the decision model on a Mac of 16 GB', () => {
  it('stays for a question in minute 29 and leaves after 30 quiet minutes', async () => {
    await up(200);
    expect(await ask()).toBe(true);
    await minutes(28.5); expect(await ask()).toBe(true);
    await minutes(28.5); expect(o.loaded.has(DECIDER)).toBe(true); expect(loads()).toBe(1);
    await minutes(3); expect(o.loaded.has(DECIDER)).toBe(false);
  }, 25_000);

  for (const loadMs of [3_300, 9_000]) it(`three questions after a rest share one load of ${loadMs / 1000} s, and each is answered`, async () => {
    await up(); await ask(); await minutes(31); expect(o.loaded.has(DECIDER)).toBe(false);
    o.specs[DECIDER].loadMs = loadMs;
    const began = now();
    expect(await Promise.all([ask('a1'), ask('a2'), ask('a3')])).toEqual([true, true, true]);
    expect(now() - began).toBeLessThan(loadMs + 700);
    expect([loads(), o.thrownAway[DECIDER] ?? 0]).toEqual([2, 0]);
  }, 15_000);

  it('a Stop during the load is quick, and the question behind it still waits for its answer', async () => {
    await up(); await ask(); await minutes(31);
    o.specs[DECIDER].loadMs = 6_000;
    const stopped = ask('a1'), behind = ask('a2');
    await sleep(100); const at = now(); abortInFlight('a1', 'user_stop');
    expect(await stopped).toBe(false); expect(now() - at).toBeLessThan(500);
    expect(await behind).toBe(true);
  }, 15_000);

  it('a Dojo restarted during the rest gets an answer from one load', async () => {
    await up(); await ask(); await minutes(31); __forgetResidencyForTests();
    o.specs[DECIDER].loadMs = 6_000;
    expect(await ask()).toBe(true); expect(loads()).toBe(2);
  }, 15_000);

  it('a question every 31 minutes costs one load and one request each', async () => {
    await up();
    for (let i = 0; i < 6; i++) { expect(await ask()).toBe(true); await minutes(31); }
    expect([loads(), o.bodies.length, o.thrownAway[DECIDER] ?? 0]).toEqual([6, 6, 0]);
  }, 15_000);
});

it('on a Mac above 16 GB the model stays', async () => {
  await up(); mac(18); await ask(); await minutes(70);
  expect(o.loaded.has(DECIDER)).toBe(true); expect(await ask()).toBe(true); expect(loads()).toBe(1);
});
