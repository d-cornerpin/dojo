// A text whose file is not on this Mac yet waits alone: every later text is taken at once, each one time, also across a
// restart. The late one follows and says when it was sent. chat.db is a tiny fake under the test home.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const program = vi.hoisted(() => vi.fn(async (..._: unknown[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: program,
}));
vi.mock('../../gateway/ws.js', async (orig) => ({ ...(await orig<typeof import('../../gateway/ws.js')>()), broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/runtime.js')>()),
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }),
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { renderInstant } from '../../memory/message-stamp.js';
import '../imessage-bridge.js';   // loaded here once, so no test pays for the first load
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const OWNER = '+12025550102';
const FRIEND = 'friend@example.com';
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
// Each test has guids of its own: the bridge remembers the ones it has handled for as long as the process lives.
let run = 0;
const guid = (rowid: number): string => `guid-${run}-${rowid}`;
const taken = (): string[] => (getDb().prepare("SELECT external_message_id AS guid FROM messages WHERE role = 'user' AND external_message_id IS NOT NULL ORDER BY seq").all() as Array<{ guid: string }>).map(r => r.guid);
const words = (rowid: number): string => (getDb().prepare('SELECT content FROM messages WHERE external_message_id = ?').get(guid(rowid)) as { content: string }).content;
const cursor = (): string => (getDb().prepare("SELECT value FROM config WHERE key = 'imessage_last_rowid'").get() as { value: string }).value;

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([
    { address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: FRIEND, name: 'Friend', sharing_level: 'open_book' },
  ]));
});
let chat: ReturnType<typeof fakeMessagesDb>;
let bridge: typeof import('../imessage-bridge.js');
/** A new process: nothing the bridge held in memory is left. */
const boot = async (): Promise<void> => { vi.resetModules(); bridge = await import('../imessage-bridge.js'); bridge.startIMBridge(OWNER); };
beforeEach(() => {
  run++;
  getDb().prepare('DELETE FROM messages').run();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_last_rowid', '100')").run();
  program.mockClear();
  chat = fakeMessagesDb(chatPath, [OWNER, FRIEND]);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => { bridge.stopIMBridge(); vi.useRealTimers(); chat.close(); fs.rmSync(chatPath, { force: true }); });

const SENT_MS = Date.now() - 10 * 60_000;   // well before it is taken, so the arrival time cannot pass for it
const text = (rowid: number, chatId: 1 | 2, body: string, files = 0): void => {
  chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, ?, 0, 0, ?)')
    .run(rowid, body, (SENT_MS - 978307200000) * 1e6, files, guid(rowid));
  chat.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chatId, rowid);
};
const PICTURE = '\uFFFC';
const arrive = (rowid: number): void => {
  const file = path.join(path.dirname(chatPath), `clip-${rowid}.txt`);
  fs.writeFileSync(file, 'the clip');
  chat.prepare('INSERT INTO attachment VALUES (?, ?, ?, ?, ?)').run(rowid, file, 'text/plain', 'clip.txt', 8);
  chat.prepare('INSERT INTO message_attachment_join VALUES (?, ?)').run(rowid, rowid);
};
const polls = (n: number): Promise<unknown> => vi.advanceTimersByTimeAsync(5000 * n);
const SENT_BEFORE = `This was sent ${renderInstant(SENT_MS)}, BEFORE the later texts`;

describe('a file that is still downloading', () => {
  it("does not hold the same person's next text; the file follows and says it was sent before", async () => {
    text(101, 1, PICTURE, 1);
    text(102, 1, 'call me now');
    await boot();
    await polls(2);
    expect(taken()).toEqual([guid(102)]);
    expect(cursor()).toBe('100');
    arrive(101);
    await polls(2);
    expect(taken()).toEqual([guid(102), guid(101)]);
    expect(words(101)).toContain(SENT_BEFORE);
    expect(words(102)).not.toContain('This was sent');
    expect(cursor()).toBe('102');
  });

  it("does not hold another person's text, also behind a long run of texts", async () => {
    text(101, 2, PICTURE, 1);
    for (let rowid = 102; rowid < 130; rowid++) text(rowid, 2, `more ${rowid}`);
    text(130, 1, 'call me now');
    await boot();
    await polls(1);
    expect(taken()).toHaveLength(29);
    expect(taken().at(-1)).toBe(guid(130));
  });

  it('says nothing of the kind when no later text of that person was taken first', async () => {
    text(101, 2, PICTURE, 1);
    text(102, 1, 'call me now');
    await boot();
    await polls(1);
    arrive(101);
    text(103, 2, 'did you see it');
    await polls(1);
    expect(taken()).toEqual([guid(102), guid(101), guid(103)]);
    expect(words(101)).not.toContain('This was sent');
  });

  it.each([['', false], [', and the note of handled texts was not written', true]])('is still owed after a restart, and nothing is taken twice%s', async (_, lost) => {
    text(101, 1, PICTURE, 1);
    text(102, 1, 'call me now');
    text(103, 1, 'status');
    await boot();
    await vi.waitFor(() => expect(program).toHaveBeenCalledTimes(1));
    await polls(1);
    bridge.stopIMBridge();
    if (lost) getDb().prepare("UPDATE config SET value = json_remove(value, '$[0]') WHERE key = 'imessage_recent_guids'").run();
    await boot();
    await polls(2);
    expect(taken()).toEqual([guid(102)]);
    arrive(101);
    await polls(1);
    expect(taken()).toEqual([guid(102), guid(101)]);
    expect(words(101)).toContain(SENT_BEFORE);
    expect(program).toHaveBeenCalledTimes(1);
    expect(cursor()).toBe('103');
  });

  it('is told as not arrived after a minute, with the time it was sent', async () => {
    text(101, 1, PICTURE, 1);
    text(102, 1, 'did you see it');
    await boot();
    await polls(15);
    expect(taken()).toEqual([guid(102), guid(101)]);
    expect(words(101)).toContain('never finished downloading');
    expect(words(101)).toContain(SENT_BEFORE);
  });
});
