// The first account's row stays when it is disconnected. "Add account" signs in to that blank row, so the slot
// getters (and the Teams watcher) see the account again. Every call of the sign-in has a time limit.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../office-packages.js', () => ({ installOfficePackages: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import * as ms from '../auth.js';
import * as msRows from '../accounts.js';
import * as google from '../../google/auth.js';
import * as googleRows from '../../google/accounts.js';

const signals: unknown[] = [];
beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  signals.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    signals.push(init?.signal);
    // One answer serves the token exchange, Graph's /me and Google's userinfo.
    return new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, id: 'person', mail: 'again@example.com', email: 'again@example.com' }));
  }));
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe('signing in again after the first account was disconnected', () => {
  it.each([
    ['Microsoft', ms, () => msRows.insertMicrosoftAccount({ id: 'agent', kind: 'agent', position: 1, email: 'first@example.com', connected: true }), () => msRows.listMicrosoftAccounts('agent'), ms.disconnectMicrosoftAccount],
    ['Google', google, () => googleRows.insertGoogleAccount({ id: 'agent', kind: 'agent', position: 1, email: 'first@example.com', connected: true }), () => googleRows.listGoogleAccounts('agent'), google.disconnectGoogleAccount],
  ] as const)('%s: "Add account" fills the blank row instead of adding a second one', async (_name, auth, connect, rows, disconnect) => {
    connect();
    disconnect('agent');
    const result = await auth.exchangeCodeForTokens('code', 'http://localhost/cb', 'verifier', { kind: 'agent' });
    expect(result.success).toBe(true);
    expect(rows().map((a) => [a.id, a.email, a.connected])).toEqual([['agent', 'again@example.com', true]]);
    expect(signals.length).toBeGreaterThan(1);
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
  });
});
