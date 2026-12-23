// A saved cursor past the database's end (a rebuild, a restore, or a move to a new Mac) must be
// set back to the database's last row: old rows are never read as new, and rows added later are
// still heard. imsg/osascript are mocks; chat.db is a tiny fake under the test home.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: vi.fn(async () => ''),
}));
vi.mock('../../gateway/ws.js', async (orig) => ({
  ...(await orig<typeof import('../../gateway/ws.js')>()),
  broadcast: vi.fn(),
}));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/runtime.js')>()),
  getAgentRuntime: () => ({ handleMessage: async () => {} }),
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { startIMBridge, stopIMBridge } from '../imessage-bridge.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const SENDER = '+12025550198';
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const cursor = (): string | undefined =>
  (getDb().prepare("SELECT value FROM config WHERE key = 'imessage_last_rowid'").get() as { value: string } | undefined)?.value;
const setCursor = (value: string): void => {
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_last_rowid', ?)").run(value);
};
const stored = (needle: string): boolean =>
  getDb().prepare("SELECT 1 FROM messages WHERE content LIKE ? LIMIT 1").get(`%${needle}%`) !== undefined;
const appleNow = (): number => (Date.now() - 978307200000) * 1e6;
const addRow = (rowId: number, text: string, guid: string): void => {
  const chat = new Database(chatPath);
  chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(rowId, text, appleNow(), guid);
  chat.prepare('INSERT INTO chat_message_join VALUES (1, ?)').run(rowId);
  chat.close();
};
async function until(cond: () => boolean, ms = 7000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
}

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: SENDER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
});
afterAll(() => { stopIMBridge(); fs.rmSync(chatPath, { force: true }); });

describe('a saved cursor past the database end is repaired', () => {
  it('a saved cursor past the end is set back to the end and later rows are still heard', async () => {
    stopIMBridge();
    setCursor('500');
    fs.rmSync(chatPath, { force: true });
    const chat = fakeMessagesDb(chatPath, [SENDER]);
    const now = appleNow();
    chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(101, 'a-one', now, 'guid-c1-a');
    chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(102, 'a-two', now, 'guid-c1-b');
    chat.prepare('INSERT INTO chat_message_join VALUES (1, 101), (1, 102)').run();
    chat.close();
    startIMBridge(SENDER);
    await until(() => cursor() === '102');
    expect(cursor()).toBe('102');
    expect(stored('a-one')).toBe(false);
    expect(stored('a-two')).toBe(false);
    addRow(103, 'a-three', 'guid-c1-c');
    await until(() => stored('a-three'));
    expect(stored('a-three')).toBe(true);
    stopIMBridge();
  });

  it('a rebuild while running is set back to the new database end', async () => {
    stopIMBridge();
    setCursor('102');
    fs.rmSync(chatPath, { force: true });
    const chat = fakeMessagesDb(chatPath, [SENDER]);
    const now = appleNow();
    chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(101, 'b-old-one', now, 'guid-c2-a');
    chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(102, 'b-old-two', now, 'guid-c2-b');
    chat.prepare('INSERT INTO chat_message_join VALUES (1, 101), (1, 102)').run();
    chat.close();
    startIMBridge(SENDER);
    // The database is replaced under the running bridge.
    fs.rmSync(chatPath, { force: true });
    const fresh = fakeMessagesDb(chatPath, [SENDER]);
    fresh.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(4, 'b-four', now, 'guid-c2-c');
    fresh.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(5, 'b-five', now, 'guid-c2-d');
    fresh.prepare('INSERT INTO chat_message_join VALUES (1, 4), (1, 5)').run();
    fresh.close();
    await until(() => cursor() === '5');
    expect(cursor()).toBe('5');
    expect(stored('b-four')).toBe(false);
    expect(stored('b-five')).toBe(false);
    addRow(6, 'b-six', 'guid-c2-e');
    await until(() => stored('b-six'));
    expect(stored('b-six')).toBe(true);
    stopIMBridge();
  });

  it('a cursor below the end is left alone and the waiting texts are read', async () => {
    stopIMBridge();
    setCursor('100');
    fs.rmSync(chatPath, { force: true });
    const chat = fakeMessagesDb(chatPath, [SENDER]);
    const now = appleNow();
    chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(101, 'c-one', now, 'guid-c3-a');
    chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(102, 'c-two', now, 'guid-c3-b');
    chat.prepare('INSERT INTO chat_message_join VALUES (1, 101), (1, 102)').run();
    chat.close();
    startIMBridge(SENDER);
    await until(() => cursor() === '102');
    expect(cursor()).toBe('102');
    expect(stored('c-one')).toBe(true);
    expect(stored('c-two')).toBe(true);
    stopIMBridge();
  });
});
