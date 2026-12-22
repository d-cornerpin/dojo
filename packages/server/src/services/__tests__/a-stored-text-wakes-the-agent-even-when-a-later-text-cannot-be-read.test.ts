import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const mocks = vi.hoisted(() => ({
  broadcast: vi.fn(),
  handleMessage: vi.fn(async () => {}),
}));
const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));

vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: runMock,
}));
vi.mock('../../gateway/ws.js', async (orig) => ({
  ...(await orig<typeof import('../../gateway/ws.js')>()),
  broadcast: mocks.broadcast,
}));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/runtime.js')>()),
  getAgentRuntime: () => ({ handleMessage: mocks.handleMessage }),
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { startIMBridge, stopIMBridge } from '../imessage-bridge.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const OWNER = '+12025550198';
const FRIEND = '+14045550102';
const STRANGER = '+19995550111';
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');

const storedCount = (guid: string): number =>
  (getDb().prepare('SELECT COUNT(*) AS n FROM messages WHERE external_message_id = ?').get(guid) as { n: number }).n;

/** A text row in the fake chat.db, written the way the Messages app writes one. */
const insertRow = (rowid: number, chatId: number, body: string, guid: string): void => {
  const chat = new Database(chatPath);
  chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(rowid, body, (Date.now() - 978307200000) * 1e6, guid);
  chat.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chatId, rowid);
  chat.close();
};

/** Run the real bridge over the fake chat.db under fake timers; the boot poll plus one 5 s tick. */
const runPolls = async (): Promise<void> => {
  vi.useFakeTimers();
  startIMBridge(OWNER);
  await vi.advanceTimersByTimeAsync(5000);
};

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }, { address: FRIEND, name: 'Friend', sharing_level: 'dont_overshare' }]));
  const chat = fakeMessagesDb(chatPath, [OWNER, FRIEND, STRANGER]);
  chat.close();
});

afterAll(() => { stopIMBridge(); fs.rmSync(chatPath, { force: true }); });

beforeEach(() => {
  mocks.handleMessage.mockClear().mockImplementation(async () => {});
  runMock.mockClear();
  // A stored row from an earlier case must not re-read: the cursor starts each case before its own rows.
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_last_rowid', '100')").run();
  const chat = new Database(chatPath);
  chat.prepare('DELETE FROM message').run();
  chat.prepare('DELETE FROM chat_message_join').run();
  chat.close();
});

afterEach(() => { stopIMBridge(); vi.useRealTimers(); });

const addUnreadableAttachment = (rowid: number): void => {
  const chat = new Database(chatPath);
  chat.prepare('UPDATE message SET cache_has_attachments = 1 WHERE ROWID = ?').run(rowid);
  chat.prepare('INSERT INTO message_attachment_join VALUES (?, 1)').run(rowid);
  chat.prepare('INSERT INTO attachment VALUES (1, ?, ?, ?, 10)').run(Buffer.from([0, 1, 2]), 'image/png', 'a.png');
  chat.close();
};

describe('a stored text wakes the agent', () => {
  it('even when a later text of the same pass cannot be read', async () => {
    insertRow(101, 2, 'where are we meeting', 'GUID-wake-throw-1');
    insertRow(102, 2, 'look at this', 'GUID-wake-throw-2');
    addUnreadableAttachment(102);
    try {
      await runPolls();
      expect(storedCount('GUID-wake-throw-1')).toBe(1);
      expect(mocks.handleMessage).toHaveBeenCalledTimes(1);
      expect(mocks.handleMessage.mock.calls[0]).toEqual(['primary', '']);
    } finally {
      const chat = new Database(chatPath);
      chat.prepare('DELETE FROM message_attachment_join').run();
      chat.prepare('DELETE FROM attachment').run();
      chat.close();
    }
  });

  it('once for two plain texts of one pass', async () => {
    insertRow(101, 2, 'hello', 'GUID-wake-two-1');
    insertRow(102, 2, 'are you there', 'GUID-wake-two-2');
    await runPolls();
    expect(mocks.handleMessage).toHaveBeenCalledTimes(1);
  });
});
