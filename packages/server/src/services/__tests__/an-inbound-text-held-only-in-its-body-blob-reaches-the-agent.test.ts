// An inbound text whose words live only in its attributedBody blob (text NULL) reaches the agent as its inbound message.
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
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const WORDS = 'bring the spare key tonight';
const PLAIN = 'pick up bread on the way';

// The smallest sound typedstream blob: header bytes, the NSString marker, the bytes that lead to
// the '+' string value byte, the length (one byte), the UTF-8 words, trailing bytes.
const bodyBlob = (words: string): Buffer => {
  const bytes = Buffer.from(words, 'utf8');
  return Buffer.concat([
    Buffer.from([0x04, 0x03, 0x84, 0x02, 0x10, 0x48]),
    Buffer.from('NSString', 'latin1'),
    Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]),
    Buffer.from([bytes.length]),
    bytes,
    Buffer.from([0x86, 0x84]),
  ]);
};

const storedHas = (needle: string): boolean =>
  getDb().prepare('SELECT 1 FROM messages WHERE content LIKE ? AND authorized = 1 LIMIT 1').get(`%${needle}%`) !== undefined;

/** An inbound text row in the fake chat.db, written the way the Messages app writes one. */
const insertRow = (rowid: number, chatId: number, body: string | null, blob: Buffer | null, guid: string): void => {
  const chat = new Database(chatPath);
  chat.prepare('INSERT INTO message (ROWID, text, attributedBody, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, ?, 0, ?, 0, 0, 0, ?)').run(rowid, body, blob, (Date.now() - 978307200000) * 1e6, guid);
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
  const chat = fakeMessagesDb(chatPath, [OWNER, FRIEND]);
  chat.close();
});

afterAll(() => { stopIMBridge(); fs.rmSync(chatPath, { force: true }); });

beforeEach(() => {
  mocks.handleMessage.mockClear().mockImplementation(async () => {});
  runMock.mockClear();
  // The cursor starts each case before its own rows.
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_last_rowid', '100')").run();
  const chat = new Database(chatPath);
  chat.prepare('DELETE FROM message').run();
  chat.prepare('DELETE FROM chat_message_join').run();
  chat.close();
});

afterEach(() => { stopIMBridge(); vi.useRealTimers(); });

describe('an inbound text held only in its body blob reaches the agent', () => {
  it('as its stored inbound message, woken like any other text', async () => {
    insertRow(101, 2, null, bodyBlob(WORDS), 'GUID-blob-in-1');
    await runPolls();
    expect(storedHas(WORDS)).toBe(true);
    expect(mocks.handleMessage).toHaveBeenCalledTimes(1);
    expect(mocks.handleMessage.mock.calls[0]).toEqual(['primary', '']);
  });

  it('and a plain text row still arrives (control)', async () => {
    insertRow(101, 2, PLAIN, null, 'GUID-plain-in-1');
    await runPolls();
    expect(storedHas(PLAIN)).toBe(true);
    expect(mocks.handleMessage).toHaveBeenCalledTimes(1);
  });
});
