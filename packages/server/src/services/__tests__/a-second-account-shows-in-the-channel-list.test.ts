// The agent's channel list counts every connected account, not only the first of each kind: a working
// second mailbox shows, and a second work Microsoft account makes Teams available.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { insertGoogleAccount } from '../../google/accounts.js';
import { insertMicrosoftAccount } from '../../microsoft/accounts.js';
import { getChannelCapabilities, listChannelStatuses, listIntegrationStatuses } from '../capability-registry.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a second account shows in the channel list', () => {
  it('a broken first mailbox and a working second one: the second is listed and email reads live', () => {
    insertGoogleAccount({ kind: 'agent', email: 'first@example.com', connected: false, watchEmail: true, sendEmail: true });
    insertGoogleAccount({ kind: 'agent', email: 'second@example.com', connected: true, watchEmail: true, sendEmail: false });
    const { mailboxes } = getChannelCapabilities();
    expect(mailboxes).toEqual([
      { provider: 'gmail', id: expect.any(String), slot: 'agent', address: 'second@example.com', monitorInbound: true, sendOutbound: false },
    ]);
    expect(listChannelStatuses().find((c) => c.name === 'email')).toMatchObject({ configured: true, inboundLive: true });
    expect(listIntegrationStatuses().find((s) => s.name === 'google')).toEqual({ name: 'google', configured: true, connected: true });
  });

  it('a second work Microsoft account that is connected makes Teams available', () => {
    insertMicrosoftAccount({ kind: 'agent', email: 'home@example.com', accountType: 'msa', connected: true });
    insertMicrosoftAccount({ kind: 'agent', email: 'work@example.com', accountType: 'entra', connected: true });
    expect(getChannelCapabilities().teams.available).toBe(true);
    expect(getChannelCapabilities().mailboxes.map((m) => m.address)).toEqual(['home@example.com', 'work@example.com']);
  });
});
