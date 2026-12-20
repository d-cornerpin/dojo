// A box where the owner has no phone number still lists the mail and Teams doors that are set up.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => false }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true, imsgMayControl: () => true }));

import { runMigrations } from '../../db/migrations.js';
import { ownerDoors, ownerNow } from '../owner-now.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { insertGoogleAccount } from '../../google/accounts.js';
import { insertMicrosoftAccount } from '../../microsoft/accounts.js';
import { insertMessage } from '../../memory/message-store.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES ('primary', 'Agent')`).run();
  mockDb.current.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')`).run();
  clearPlatformConfigCache();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const setConfig = (key: string, value: string): void => {
  mockDb.current!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
const switchOn = (): void => { setConfig('initiative', 'on'); };

const mailBox = (sendEmail: boolean): void => {
  insertGoogleAccount({ kind: 'agent', email: 'agent@example.com', connected: true, sendEmail });
  insertGoogleAccount({ kind: 'user', email: 'owner@example.com', connected: true });
};

const teamsBox = (ownerPrimary: boolean): void => {
  insertMicrosoftAccount({ kind: 'agent', email: 'work@example.com', accountType: 'entra', connected: true });
  setConfig('teams_approved_senders', JSON.stringify([{ address: 'owner@example.com', name: 'Owner', is_primary: ownerPrimary, sharing_level: 'open_book' }]));
  insertMessage({ agentId: 'primary', role: 'user', content: '[SOURCE: TEAMS MESSAGE FROM Owner] hi', channel: 'teams', senderId: 'owner@example.com', inboundMeta: JSON.stringify({ channel: 'teams', sender: 'owner@example.com', chatId: 'chat-1', relation: 'owner' }) });
};

describe('a box with no phone number for the owner', () => {
  it('keeps its mail and Teams doors', () => {
    mailBox(true); teamsBox(true); switchOn();
    expect(ownerDoors().map((d) => d.door)).toEqual(['dashboard', 'email', 'teams']);
  });

  it('does not tell the agent that nothing reaches the owner', () => {
    mailBox(true); teamsBox(true); switchOn();
    expect(ownerNow([])).not.toContain('Nothing reaches');
  });

  it('with nothing set up has only the dashboard door, and says nothing reaches the owner', () => {
    switchOn();
    expect(ownerDoors().map((d) => d.door)).toEqual(['dashboard']);
    expect(ownerNow([])).toContain('Nothing reaches');
  });
});
