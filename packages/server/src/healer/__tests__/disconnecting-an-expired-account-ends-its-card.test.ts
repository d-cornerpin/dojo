// Disconnecting the first account keeps its row, and ends the owner's "connection expired" card with it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: async () => undefined }));

import { runMigrations } from '../../db/migrations.js';
import { noteSignInExpired } from '../../services/account-owner-cards.js';
import { insertGoogleAccount } from '../../google/accounts.js';
import { disconnectGoogle, disconnectGoogleAccount } from '../../google/auth.js';
import { insertMicrosoftAccount } from '../../microsoft/accounts.js';
import { disconnectMicrosoft, disconnectMicrosoftAccount } from '../../microsoft/auth.js';
import { standingOwnerNotices } from '../owner-notice-kinds.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a disconnected account asks for no new sign-in', () => {
  it.each([
    ['Google, by account', 'google_accounts', () => disconnectGoogleAccount('agent')],
    ['Google, by slot', 'google_accounts', () => disconnectGoogle('agent')],
    ['Microsoft, by account', 'microsoft_accounts', () => disconnectMicrosoftAccount('agent')],
    ['Microsoft, by slot', 'microsoft_accounts', () => disconnectMicrosoft('agent')],
  ] as const)('%s', (_name, table, disconnect) => {
    const insert = table === 'google_accounts' ? insertGoogleAccount : insertMicrosoftAccount;
    insert({ id: 'agent', kind: 'agent', position: 1, email: 'agent@example.com', connected: false });
    noteSignInExpired(table, 'agent', 'The account needs signing in again.');
    expect(standingOwnerNotices()).toHaveLength(1);
    disconnect();
    expect(standingOwnerNotices()).toEqual([]);
  });
});
