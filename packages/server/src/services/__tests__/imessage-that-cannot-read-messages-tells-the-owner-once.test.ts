// macOS taking the Dojo's Full Disk Access (usually after an update) stops the poll opening the Messages database:
// the owner is told once with the words that give the access back, the Health page says Disconnected, and the first
// poll that reads the database again ends the card and shows Connected. A missing database is the same news.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { LogEntry } from '@dojo/shared';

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
import { getIMBridgeStatus, stopIMBridge } from '../imessage-bridge.js';
import { messagesReadable } from '../imessage-health.js';
import { setChannelEnabled } from '../agent-controls.js';
import { setLogBroadcast } from '../../logger.js';

const OWNER = '+14045550103';
const lines: LogEntry[] = [];
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const setConfig = (key: string, value: string) =>
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
const toldRows = (): number =>
  (getDb().prepare("SELECT COUNT(*) AS n FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imessage-read'")
    .get() as { n: number }).n;
// As root, mode 000 does not block an open, so no unreadable database can be built: those cases skip.
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

beforeAll(() => {
  setLogBroadcast((e) => { lines.push(e); });
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare("DELETE FROM config WHERE key IN ('imessage_recipient', 'imessage_default_sender')").run();
  setConfig('imessage_last_rowid', '100');
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' },
  ]));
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
afterAll(() => { stopIMBridge(); vi.useRealTimers(); fs.rmSync(chatPath, { force: true }); });

describe('an iMessage bridge that cannot read Messages tells the owner once', () => {
  it.skipIf(asRoot)('a database macOS will not let it open is told once, and the status says not connected', async () => {
    vi.useFakeTimers();
    fs.chmodSync(chatPath, 0o000);
    const r = await setChannelEnabled('imessage', true);
    expect(r.ok).toBe(true);
    await vi.advanceTimersByTimeAsync(3 * 5000); // three further 5s polls after the one at start-up
    expect(toldRows()).toBe(1);
    const status = getIMBridgeStatus();
    expect(status.running).toBe(true);
    expect(status.connected).toBe(false);
    // The card row stays one however often the notice is called; only the log shows a repeat across the four polls.
    expect(lines.filter((l) => l.message === 'Messages database cannot be opened; incoming iMessages stop until it can').length).toBe(1);
    expect(lines.some((l) => l.message === 'iMessage polling error')).toBe(false);
  });

  it.skipIf(asRoot)('the first poll that reads the database again ends the card and shows Connected', async () => {
    fs.chmodSync(chatPath, 0o600);
    await vi.advanceTimersByTimeAsync(5000);
    expect(toldRows()).toBe(0);
    const status = getIMBridgeStatus();
    expect(status.running).toBe(true);
    expect(status.connected).toBe(true);
  });

  it.skipIf(asRoot)('a missing database is told like an unreadable one', async () => {
    fs.rmSync(chatPath);
    await vi.advanceTimersByTimeAsync(5000);
    expect(toldRows()).toBe(1);
    expect(getIMBridgeStatus().connected).toBe(false);
  });

  it.skipIf(asRoot)('messagesReadable answers the open: true when readable, false at mode 000, false when missing', () => {
    fs.writeFileSync(chatPath, '');
    fs.chmodSync(chatPath, 0o600);
    expect(messagesReadable()).toBe(true);
    fs.chmodSync(chatPath, 0o000);
    expect(messagesReadable()).toBe(false);
    fs.rmSync(chatPath);
    expect(messagesReadable()).toBe(false);
  });
});
