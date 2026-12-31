import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
const logged = vi.hoisted(() => [] as unknown[]);
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: (_m: string, d?: { failure?: string }) => { if (d?.failure) logged.push(d.failure); } }),
}));

import { runMigrations } from '../../db/migrations.js';
import '../decision-ask.js';
import { installDecisionModel } from './decision-fake.js';

let decide: typeof import('../decide.js').decide;
let answers: boolean;
const ask = () => decide({}, { q: { type: 'noul', instructions: 'q?' } }, { purpose: 'probe', agentId: 'a' });

beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  installDecisionModel(mockDb.current);
  logged.length = 0;
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal;
  });
  vi.stubGlobal('fetch', vi.fn((_url: string, { signal }: { signal: AbortSignal }) => new Promise((ok, no) => {
    signal.addEventListener('abort', () => no(new Error('cut')));
    if (answers) ok(Response.json({ answers: { q: { noul: 0.9 } } }));
  })));
  vi.resetModules();   // the log's one line a minute starts afresh
  ({ decide } = await import('../decide.js'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); mockDb.current?.close(); });

describe('a decision cut short', () => {
  it('a question to a loaded model that runs out of time is logged as a timeout, once', async () => {
    answers = true;
    expect(await ask()).not.toBeNull();
    answers = false;
    const asked = ask();
    await vi.advanceTimersByTimeAsync(2_600);
    expect(await asked).toBeNull();
    expect(logged).toEqual(['timeout']);
  });

  it('a load cut at its own limit adds no line to the timeout of the question that began it', async () => {
    answers = false;
    const asked = ask();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await asked).toBeNull();
    expect(logged).toEqual(['timeout']);
  });

  it('a question the user stopped is logged as stopped, not as a timeout', async () => {
    answers = false;
    const asked = ask();
    await vi.advanceTimersByTimeAsync(5);
    (await import('../shared-state.js')).abortInFlight('a', 'user_stop');
    await vi.advanceTimersByTimeAsync(5);
    expect(await asked).toBeNull();
    expect(logged).toEqual(['stopped']);
  });
});
