// A model asked for again after the limit is raised has one slot; what waited for it joins that slot.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current! }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

const P = 'prov-fixture';
const limit = (n: number) => mockDb.current!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('ollama_max_concurrent_models', ?)").run(String(n));
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  vi.resetModules();
  mockDb.current = new Database(':memory:');
  mockDb.current.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);');
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('raising the model limit while a request waits', () => {
  it('leaves no slot stuck and runs one call of a model at a time', async () => {
    const { getOllamaLock } = await import('../ollama-lock.js');
    const lock = getOllamaLock();
    limit(1);
    await lock.acquire(P, 'a');
    const started: string[] = [];
    void lock.acquire(P, 'b', 5_000).then(() => { started.push('older'); });
    limit(2);
    void lock.acquire(P, 'b', 5_000).then(() => { started.push('newer'); });
    await settle();
    expect(started).toEqual(['older']);

    lock.release(P, 'a');
    await settle();
    expect(started).toEqual(['older']);
    lock.release(P, 'b');
    await settle();
    expect(started).toEqual(['older', 'newer']);
    lock.release(P, 'b');
    expect(lock.getStatus().slots.every((s) => s.activeRequests === 0)).toBe(true);
  });
});
