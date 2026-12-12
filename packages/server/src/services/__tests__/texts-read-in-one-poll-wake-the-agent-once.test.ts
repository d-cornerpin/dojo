// Texts that arrive together in one poll read become ONE turn: the poll defers the wake and wakes the agent once
// itself after its pass, so a burst is answered as a single message. processInboundIMessage tells the caller whether
// the row it just stored needs the agent woken. imsg/osascript are mocks; the inbound path is called directly, and
// the poll cases drive startIMBridge over a tiny fake chat.db under the test home.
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
import { processInboundIMessage, startIMBridge, stopIMBridge, type InboundIMessageOutcome } from '../imessage-bridge.js';

const OWNER = '+12025550198';
const FRIEND = '+14045550102';
const STRANGER = '+19995550111';
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');

const storedCount = (guid: string): number =>
  (getDb().prepare('SELECT COUNT(*) AS n FROM messages WHERE external_message_id = ?').get(guid) as { n: number }).n;

/** The dispatched row's wake flag; every case here dispatches (none is a command), so a command is a failure. */
function wakesFlag(result: InboundIMessageOutcome): boolean {
  if (result.outcome !== 'dispatched') throw new Error(`expected dispatched, got ${result.outcome}`);
  return result.wakes;
}

/** A text row in the fake chat.db, written the way the Messages app writes one. */
const insertRow = (rowid: number, chatId: number, body: string, guid: string): void => {
  const chat = new Database(chatPath);
  chat.prepare('INSERT INTO message VALUES (?, ?, 0, ?, 0, 0, 0, ?)').run(rowid, body, (Date.now() - 978307200000) * 1e6, guid);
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
  fs.mkdirSync(path.dirname(chatPath), { recursive: true });
  const chat = new Database(chatPath);
  chat.exec(`
    CREATE TABLE message(ROWID INTEGER PRIMARY KEY, text TEXT, is_from_me INTEGER, date INTEGER, cache_has_attachments INTEGER, associated_message_type INTEGER, item_type INTEGER, guid TEXT);
    CREATE TABLE chat(ROWID INTEGER PRIMARY KEY, chat_identifier TEXT);
    CREATE TABLE chat_message_join(chat_id INTEGER, message_id INTEGER);
    CREATE TABLE message_attachment_join(message_id INTEGER, attachment_id INTEGER);
    CREATE TABLE attachment(ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT, total_bytes INTEGER);
  `);
  chat.prepare('INSERT INTO chat VALUES (1, ?), (2, ?), (3, ?)').run(OWNER, FRIEND, STRANGER);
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

describe('texts read in one poll', () => {
  it('defers the wake: the row is stored, the agent is not woken, and the caller is told this row wakes', async () => {
    const result = await processInboundIMessage({ sender: FRIEND, cleanedText: 'Hey', advanceRowId: null, wakeAgent: true, externalMessageId: 'GUID-burst-defer', deferWake: true });
    expect(storedCount('GUID-burst-defer')).toBe(1);
    expect(mocks.handleMessage).not.toHaveBeenCalled();
    expect(wakesFlag(result)).toBe(true);
  });

  it('without the deferral the same text wakes the agent once, as today', async () => {
    const result = await processInboundIMessage({ sender: FRIEND, cleanedText: 'can you', advanceRowId: null, wakeAgent: true, externalMessageId: 'GUID-burst-now' });
    expect(mocks.handleMessage).toHaveBeenCalledTimes(1);
    expect(wakesFlag(result)).toBe(true);
  });

  it("a stranger's text is stored but never wakes the agent", async () => {
    const result = await processInboundIMessage({ sender: STRANGER, cleanedText: 'Hey there', advanceRowId: null, wakeAgent: true, externalMessageId: 'GUID-stranger-defer', deferWake: true });
    expect(mocks.handleMessage).not.toHaveBeenCalled();
    expect(wakesFlag(result)).toBe(false);
  });
});

describe('texts read in one poll become one turn', () => {
  it('three texts read in one pass are all stored before the agent is woken, and it is woken once', async () => {
    const guids = ['GUID-poll-burst-1', 'GUID-poll-burst-2', 'GUID-poll-burst-3'];
    let storedAtWake = 0;
    mocks.handleMessage.mockImplementation(async () => {
      storedAtWake = guids.reduce((n, guid) => n + storedCount(guid), 0);
    });
    insertRow(101, 2, 'where are we meeting', guids[0]);
    insertRow(102, 2, 'or should I come by', guids[1]);
    insertRow(103, 2, 'call me when you are close', guids[2]);
    await runPolls();
    expect(mocks.handleMessage).toHaveBeenCalledTimes(1);
    expect(mocks.handleMessage.mock.calls[0]).toEqual(['primary', '']);
    expect(storedAtWake).toBe(3);
  });

  it('a status command is answered at once, and the texts after it still wake the agent once', async () => {
    insertRow(101, 1, 'status', 'GUID-poll-cmd-owner');
    insertRow(102, 2, 'did you see the game last night', 'GUID-poll-cmd-1');
    insertRow(103, 2, 'what a finish', 'GUID-poll-cmd-2');
    await runPolls();
    expect(runMock.mock.calls.some((call) => JSON.stringify(call).includes(OWNER))).toBe(true);
    expect(mocks.handleMessage).toHaveBeenCalledTimes(1);
    expect(mocks.handleMessage.mock.calls[0]).toEqual(['primary', '']);
  });

  it('a pass with only a stranger text stores it and wakes nothing', async () => {
    insertRow(101, 3, 'open the gate for me', 'GUID-poll-stranger-1');
    await runPolls();
    expect(storedCount('GUID-poll-stranger-1')).toBe(1);
    expect(mocks.handleMessage).not.toHaveBeenCalled();
  });
});
