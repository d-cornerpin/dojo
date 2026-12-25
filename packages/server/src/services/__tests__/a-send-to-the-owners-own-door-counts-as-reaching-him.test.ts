// A send down the owner's own door (his Teams chat, his number from the voice list) counts as having reached him.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { insertMicrosoftAccount } from '../../microsoft/accounts.js';
import { insertMessage } from '../../memory/message-store.js';
import { raised } from '../raise/raises.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES ('primary', 'Agent')`).run();
  mockDb.current
    .prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')`)
    .run();
  clearPlatformConfigCache();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

const setConfig = (key: string, value: string): void => {
  mockDb.current!.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)`).run(key, value);
};

// The Teams part of the box: a work Microsoft account, the owner starred on the Teams list, and one stored Teams
// row from him naming his chat.
const teamsBox = (): void => {
  insertMicrosoftAccount({ kind: 'agent', email: 'work@example.com', accountType: 'entra', connected: true });
  setConfig(
    'teams_approved_senders',
    JSON.stringify([{ address: 'owner@example.com', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]),
  );
  insertMessage({
    agentId: 'primary',
    role: 'user',
    content: '[SOURCE: TEAMS MESSAGE FROM Owner] hi',
    channel: 'teams',
    senderId: 'owner@example.com',
    inboundMeta: JSON.stringify({ channel: 'teams', sender: 'owner@example.com', chatId: 'chat-1', chatType: 'dm', relation: 'owner' }),
  });
};

// His number known only from the voice list: his iMessage record is a mail address, his starred voice caller a number.
const voiceListOnly = (): void => {
  setConfig(
    'imessage_approved_senders',
    JSON.stringify([{ address: 'owner@example.com', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]),
  );
  setConfig(
    'twilio_voice_approved_callers',
    JSON.stringify([{ address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]),
  );
};

const HOUR = 3_600_000;
const utc = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

const turn = (n: number): void => {
  mockDb.current!.prepare(
    `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
     VALUES ('primary', ?, NULL, 'none', NULL, 0, 0, ?)`,
  ).run(n, utc(Date.now() - HOUR));
};

const send = (id: string, turnNumber: number, atMs: number, channel: string, tool: string, recipient: string): void => {
  mockDb.current!
    .prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
       VALUES (?, 'primary', ?, ?, ?, ?, 'delivered', ?)`,
    )
    .run(id, turnNumber, tool, channel, recipient, utc(atMs));
};

describe("a send to the owner's own door counts as reaching him", () => {
  it('a Teams send to his own chat is an entry naming its tool', () => {
    teamsBox();
    const now = Date.now();
    turn(1);
    send('d1', 1, now - HOUR, 'teams', 'teams_send_message', 'chat-1');
    expect(raised('primary', now - 6 * HOUR, 10).map((e) => [e.channel, e.tool, e.sent])).toEqual([
      ['teams', 'teams_send_message', true],
    ]);
  });

  it('a call to his voice-list-only number is an entry naming its tool', () => {
    voiceListOnly();
    const now = Date.now();
    turn(1);
    send('d1', 1, now - HOUR, 'phone', 'voice_call', '+15550009999');
    expect(raised('primary', now - 6 * HOUR, 10).map((e) => [e.channel, e.tool, e.sent])).toEqual([
      ['phone', 'voice_call', true],
    ]);
  });

  it('a call to a contact number or a send to another chat is no entry', () => {
    teamsBox();
    voiceListOnly();
    const now = Date.now();
    turn(1);
    send('d1', 1, now - HOUR, 'phone', 'voice_call', '+15550001111');
    send('d2', 1, now - HOUR, 'teams', 'teams_send_message', 'chat-2');
    expect(raised('primary', now - 6 * HOUR, 10)).toEqual([]);
  });
});
