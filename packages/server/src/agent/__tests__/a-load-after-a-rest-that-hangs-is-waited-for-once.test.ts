// A decision model that hangs as it comes back from its rest holds the questions for 30 seconds, once; the next ones
// have the short clock again. A fetch that never answers, on a simulated clock.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import os from 'node:os';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import '../decision-ask.js';
import { __forgetResidencyForTests } from '../decide.js';
import { deliverableJudged } from '../v2/classifiers/inbound-routing.js';
import { installDecisionModel } from './decision-fake.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations(mockDb.current); installDecisionModel(mockDb.current); __forgetResidencyForTests();
  vi.useFakeTimers(); vi.spyOn(os, 'totalmem').mockReturnValue(16 * 2 ** 30);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; });
  vi.stubGlobal('fetch', vi.fn((_u: string, { signal }: { signal: AbortSignal }) => new Promise((_ok, no) => signal.addEventListener('abort', () => no(new Error('cut'))))));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); mockDb.current?.close(); });

it('waits 30 s with every question in the line, then 3.8 s', async () => {
  const waited = async (questions: number): Promise<number> => {
    const from = Date.now(); let ended = 0;
    const all = Promise.all(Array.from({ length: questions }, () => deliverableJudged('a', 'Here is the report.', false))).then(() => { ended = Date.now(); });
    await vi.advanceTimersByTimeAsync(40_000); await all;
    return ended - from;
  };
  expect(await waited(3)).toBe(30_000);
  expect(await waited(1)).toBe(3_800);
});

it('gives the question asked right after the wait the short clock too', async () => {
  const ask = () => deliverableJudged('a', 'Here is the report.', false);
  const from = Date.now(); let ended = 0;
  const both = ask().then(ask).then(() => { ended = Date.now(); });
  await vi.advanceTimersByTimeAsync(70_000); await both;
  expect(ended - from).toBe(33_800);
});
