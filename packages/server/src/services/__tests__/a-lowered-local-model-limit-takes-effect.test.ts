// Lowering 'local models at once' takes away the slots beyond it without a restart: idle ones at the next
// request, busy ones as they finish.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current! }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

const limit = (n: number): void => {
  mockDb.current!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('ollama_max_concurrent_models', ?)").run(String(n));
};

beforeEach(() => {
  vi.resetModules();
  mockDb.current = new Database(':memory:');
  mockDb.current.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);');
  limit(2);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a lowered limit on local models at once', () => {
  it('idle slots beyond it are gone at the next request', async () => {
    const lock = (await import('../ollama-lock.js')).getOllamaLock();
    await lock.acquire('p', 'alpha');
    await lock.acquire('p', 'beta');
    lock.release('p', 'alpha');
    lock.release('p', 'beta');
    limit(1);
    await lock.acquire('p', 'beta');
    expect(lock.getStatus().slots.map((s) => s.modelName)).toEqual(['beta']);
  });

  it('a busy slot beyond it goes when it finishes, and the next model waits for the other', async () => {
    const lock = (await import('../ollama-lock.js')).getOllamaLock();
    await lock.acquire('p', 'alpha');
    await lock.acquire('p', 'beta');
    limit(1);
    let third = false;
    const waiting = lock.acquire('p', 'gamma').then(() => { third = true; });
    lock.release('p', 'alpha');
    await Promise.resolve();
    expect(third).toBe(false);
    lock.release('p', 'beta');
    await waiting;
    expect(lock.getStatus().slots.map((s) => s.modelName)).toEqual(['gamma']);
  });
});
