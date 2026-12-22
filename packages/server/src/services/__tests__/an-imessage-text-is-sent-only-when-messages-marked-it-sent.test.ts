// The truth of a sent iMessage text: the send program leaving 0 only hands the words to Messages. The row Messages
// writes says what it did with them, and its newest word decides: a row Messages refused turns the Dojo's answer.
// The send program is a stand-in that leaves 0 and writes the fake Messages row; the clock is fake, so the one
// second between looks passes in a moment.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../home.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const out = vi.hoisted(() => ({ stdout: '' }));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: async () => ({ stdout: out.stdout, stderr: '' }) });
  return { ...real, default: { ...real, execFile }, execFile };
});

// The helper is a stand-in: getImsgPath points where the test says, and every run is this one mock.
const imsg = vi.hoisted(() => ({ path: null as string | null }));
const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => imsg.path,
  runMessagesProgram: runMock,
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { sendIMessageText } from '../imessage-bridge.js';

const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const OWNER = '+12025550198';
const OTHER = '+15550002222';
const WORDS = 'lunch at one';
const appleNs = (unixMs: number): number => (unixMs - 978307200000) * 1e6;

let chat: Database.Database;

// The row fake Messages writes for this send: from me, in the chat named, a second past the test's frozen clock so
// it always postdates the send attempt.
const messagesRow = (chatIdentifier: string, isSent: number, error: number): void => {
  const chatRow = chat.prepare('SELECT ROWID FROM chat WHERE chat_identifier = ?').get(chatIdentifier) as { ROWID: number };
  const inserted = chat.prepare('INSERT INTO message (text, is_from_me, date, is_sent, error) VALUES (?, 1, ?, ?, ?)')
    .run(WORDS, appleNs(Date.now() + 1000), isSent, error);
  chat.prepare('INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)').run(chatRow.ROWID, inserted.lastInsertRowid);
};

// The newest door row: door rows from earlier cases share the table, so the read takes this send's own line.
const doorDetail = (): string | null | undefined => (
  getDb().prepare("SELECT detail FROM deliveries WHERE tool = 'imessage-door' ORDER BY ROWID DESC").get() as { detail: string | null } | undefined
)?.detail;

beforeAll(() => { runMigrations(); });
beforeEach(() => {
  runMock.mockReset();
  runMock.mockImplementation(async () => '');
  imsg.path = '/stand-in/imsg';
  fs.rmSync(chatPath, { force: true });
  chat = fakeMessagesDb(chatPath, [OWNER, OTHER]);
  vi.useFakeTimers();
});
afterEach(() => { chat.close(); fs.rmSync(chatPath, { force: true }); vi.clearAllTimers(); vi.useRealTimers(); });

describe('an iMessage text is sent only when Messages marked it sent', () => {
  it('a row Messages refused with error 22, in a chat other than the recipient, answers failed and the ledger names 22', async () => {
    runMock.mockImplementation(async () => { messagesRow(OTHER, 0, 22); return ''; });
    const answer = sendIMessageText(OWNER, WORDS);
    await vi.advanceTimersByTimeAsync(1); // the send program leaves 0; the one look reads the refused row
    expect(await answer, 'the program accepted the words, Messages did not send them').toBe('failed');
    expect(doorDetail(), 'the ledger carries the Messages error code').toContain('22');
  });

  it('a row Messages marked sent answers sent', async () => {
    runMock.mockImplementation(async () => { messagesRow(OWNER, 1, 0); return ''; });
    const answer = sendIMessageText(OWNER, WORDS);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toBe('sent');
  });

  it('a row still pending after the three second-long looks answers timed-out and the ledger says Messages still holds it', async () => {
    runMock.mockImplementation(async () => { messagesRow(OWNER, 0, 0); return ''; });
    const answer = sendIMessageText(OWNER, WORDS);
    await vi.advanceTimersByTimeAsync(1);      // the send program leaves 0; the first look sees a waiting row
    await vi.advanceTimersByTimeAsync(3_000);  // the three looks a second apart, and the row never changes
    expect(await answer, 'a row Messages still holds may yet go, so it is not a plain failure').toBe('timed-out');
    expect(doorDetail(), 'the ledger says Messages still holds the text').toContain('Messages still holds it');
  });

  it('a row that turns sent during the first wait answers sent', async () => {
    runMock.mockImplementation(async () => { messagesRow(OWNER, 0, 0); return ''; });
    const answer = sendIMessageText(OWNER, WORDS);
    await vi.advanceTimersByTimeAsync(1); // the first look sees a waiting row
    chat.prepare('UPDATE message SET is_sent = 1').run(); // Messages marks the row sent
    await vi.advanceTimersByTimeAsync(1_000);             // the first wait passes; the second look sees it sent
    expect(await answer).toBe('sent');
  });

  it('no row of the words, and no chat database at all, both still answer sent', async () => {
    const noRow = sendIMessageText(OWNER, WORDS);
    await vi.advanceTimersByTimeAsync(1);
    expect(await noRow, 'nothing to read is not a failure').toBe('sent');
    fs.rmSync(chatPath, { force: true });
    const noDb = sendIMessageText(OWNER, WORDS);
    await vi.advanceTimersByTimeAsync(1);
    expect(await noDb, 'an unreadable database never turns a good send into a failure').toBe('sent');
  });
});
