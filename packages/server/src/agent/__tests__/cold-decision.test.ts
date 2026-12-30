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
import { decide, type Question } from '../decide.js';
import { abortInFlight } from '../shared-state.js';
import { getOllamaLock } from '../../services/ollama-lock.js';
import { __forgetResidencyForTests } from '../decide.js';
import { installDecisionModel } from './decision-fake.js';


const ask = (which: number) => decide({ which }, { q: { type: 'noul', instructions: 'q?' } } satisfies Record<string, Question>, { purpose: 'probe', agentId: 'a' });
const busy = () => getOllamaLock().localBusy('local');
beforeEach(() => {
  vi.spyOn(os, 'totalmem').mockReturnValue(32 * 2 ** 30);
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  installDecisionModel(mockDb.current);
  __forgetResidencyForTests();
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal;
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); mockDb.current?.close(); });
describe('the cold decision request', () => {
  it('keeps a five second load through the short clock and answers the next questions separately', async () => {
    let count = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url, { signal }) => {
      const n = ++count;
      await new Promise(r => setTimeout(r, n === 1 ? 5000 : 1));
      signal.throwIfAborted();
      return Response.json({ answers: { q: { noul: n / 10 } } });
    }));
    const first = ask(1);
    await vi.advanceTimersByTimeAsync(3810);
    expect(await first).toBeNull();
    expect(busy()).toBe(1);
    const second = ask(2);
    await vi.advanceTimersByTimeAsync(1300);
    expect((await second)?.q.noul).toBe(0.2);
    const third = ask(3);
    await vi.advanceTimersByTimeAsync(10);
    expect((await third)?.q.noul).toBe(0.3);
    expect(busy()).toBe(0);
  });
  it('shares one bounded request across ten callers, cuts on Stop and handles late rejection', async () => {
    const wire = vi.fn((_url, { signal }) => new Promise((_ok, fail) => signal.addEventListener('abort', () => fail(new Error('cut')))));
    vi.stubGlobal('fetch', wire);
    const first = ask(1);
    await vi.advanceTimersByTimeAsync(3801);
    expect(await first).toBeNull();
    const more = Array.from({ length: 9 }, (_, i) => ask(i + 2));
    await vi.advanceTimersByTimeAsync(4000);
    expect(await Promise.all(more)).toEqual(Array(9).fill(null));
    expect(wire).toHaveBeenCalledTimes(1);
    expect(busy()).toBe(1);
    await vi.advanceTimersByTimeAsync(23000);
    expect(busy()).toBe(0);
    const last = ask(11);
    await vi.advanceTimersByTimeAsync(1);
    abortInFlight('a', 'user_stop');
    await vi.advanceTimersByTimeAsync(1);
    expect(await last).toBeNull();
    expect(busy()).toBe(0);
  });
});
