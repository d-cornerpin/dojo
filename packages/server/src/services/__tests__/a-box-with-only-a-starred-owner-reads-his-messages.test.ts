// Turning the iMessage channel on with only a starred owner on the Approved list (no old recipient
// setting) starts the bridge, and his text is read. With no owner at all it is refused in plain words.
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
import { stopIMBridge } from '../imessage-bridge.js';
import { setChannelEnabled } from '../agent-controls.js';

const OWNER = '+14045550103';
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const setConfig = (key: string, value: string) =>
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
const delivered = (needle: string): boolean =>
  getDb().prepare('SELECT 1 FROM messages WHERE content LIKE ? AND authorized = 1 LIMIT 1').get(`%${needle}%`) !== undefined;

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare("DELETE FROM config WHERE key IN ('imessage_recipient', 'imessage_default_sender')").run();
  setConfig('imessage_last_rowid', '100');
  fs.mkdirSync(path.dirname(chatPath), { recursive: true });
  const chat = new Database(chatPath);
  chat.exec(`
    CREATE TABLE message(ROWID INTEGER PRIMARY KEY, text TEXT, is_from_me INTEGER, date INTEGER, cache_has_attachments INTEGER, associated_message_type INTEGER, item_type INTEGER, guid TEXT);
    CREATE TABLE chat(ROWID INTEGER PRIMARY KEY, chat_identifier TEXT);
    CREATE TABLE chat_message_join(chat_id INTEGER, message_id INTEGER);
    CREATE TABLE message_attachment_join(message_id INTEGER, attachment_id INTEGER);
    CREATE TABLE attachment(ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT, total_bytes INTEGER);
  `);
  chat.prepare('INSERT INTO chat VALUES (1, ?)').run(OWNER);
  chat.close();
});
afterAll(() => { stopIMBridge(); fs.rmSync(chatPath, { force: true }); });

describe('a box with only a starred owner reads his messages', () => {
  it('with nobody on the Approved list, turning the channel on is refused in plain words', async () => {
    setConfig('imessage_approved_senders', '[]');
    const r = await setChannelEnabled('imessage', true);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('no owner on the Approved list');
  });

  it('with only a starred owner, the bridge starts and his text is read', async () => {
    setConfig('imessage_approved_senders', JSON.stringify([
      { address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    ]));
    const r = await setChannelEnabled('imessage', true);
    expect(r.ok).toBe(true);
    await new Promise((res) => setTimeout(res, 300));
    const chat = new Database(chatPath);
    chat.prepare('INSERT INTO message VALUES (101, ?, 0, ?, 0, 0, 0, ?)').run('text-from-the-starred-owner', (Date.now() - 978307200000) * 1e6, 'guid-so-101');
    chat.prepare('INSERT INTO chat_message_join VALUES (1, 101)').run();
    chat.close();
    const end = Date.now() + 8000;
    while (!delivered('text-from-the-starred-owner') && Date.now() < end) await new Promise((res) => setTimeout(res, 25));
    expect(delivered('text-from-the-starred-owner')).toBe(true);
  }, 15000);
});
