import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import os from 'node:os';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import '../decision-ask.js';
import { decide, __forgetResidencyForTests } from '../decide.js';
import { abortInFlight } from '../shared-state.js';
import { installDecisionModel } from './decision-fake.js';

const LOAD_MS = 8_000;
const ask = (which: number, agentId: string) =>
  decide({ which }, { q: { type: 'noul', instructions: 'q?' } }, { purpose: 'probe', agentId });

let sent = 0, cut = 0;
beforeEach(() => {
  vi.spyOn(os, 'totalmem').mockReturnValue(32 * 2 ** 30);
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  installDecisionModel(mockDb.current);
  __forgetResidencyForTests();
  sent = 0; cut = 0;
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal;
  });
  // The first request takes the load time; the ones after it find the model loaded.
  vi.stubGlobal('fetch', vi.fn((_url: string, { signal }: { signal: AbortSignal }) => new Promise((ok, no) => {
    const n = ++sent;
    signal.addEventListener('abort', () => { cut++; no(new Error('cut')); });
    setTimeout(() => ok(Response.json({ answers: { q: { noul: n / 10 } } })), n === 1 ? LOAD_MS : 1);
  })));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); mockDb.current?.close(); });

describe('a Stop and the load of the decision model', () => {
  it('a Stop after the clock ran out leaves the load, and the next question is answered by it', async () => {
    const first = ask(1, 'a');
    await vi.advanceTimersByTimeAsync(3_900);
    expect(await first).toBeNull();
    abortInFlight('a', 'user_stop');
    await vi.advanceTimersByTimeAsync(LOAD_MS - 3_900 - 1_000);
    expect(cut).toBe(0);
    const other = ask(2, 'b');
    await vi.advanceTimersByTimeAsync(1_100);
    expect((await other)?.q.noul).toBe(0.2);
    expect(sent).toBe(2);
  });

  it('a Stop before the clock ran out cuts the load', async () => {
    const asked = ask(1, 'a');
    await vi.advanceTimersByTimeAsync(5);
    abortInFlight('a', 'user_stop');
    await vi.advanceTimersByTimeAsync(5);
    expect(await asked).toBeNull();
    expect(cut).toBe(1);
  });
});
