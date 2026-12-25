// The callback's error address says which card the sign-in was started on, whoever refused it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { microsoftRouter } from '../routes/microsoft.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('refused', { status: 400 })));
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

async function startedOn(slot: 'agent' | 'user'): Promise<string> {
  const res = await microsoftRouter.request(`/connect?slot=${slot}`, { method: 'POST' });
  const body = await res.json() as { data: { authUrl: string } };
  return new URL(body.data.authUrl).searchParams.get('state')!;
}

describe("a refused Microsoft sign-in on the owner's card", () => {
  it.each([['Microsoft', 'error=access_denied'], ['the token exchange', 'code=abc']])('refused by %s', async (_who, answer) => {
    const state = await startedOn('user');
    const res = await microsoftRouter.request(`/callback?${answer}&state=${state}`);
    expect(new URL(res.headers.get('location')!).searchParams.get('slot')).toBe('user');
  });
});
