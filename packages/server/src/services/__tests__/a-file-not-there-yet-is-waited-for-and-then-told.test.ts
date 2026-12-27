// Messages can store a text before it links or names the file that came with it. The text waits a minute for the file;
// after that the agent is told that something was sent and did not arrive. chat.db is a tiny fake under the test home.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: vi.fn(async () => ''),
}));
vi.mock('../../gateway/ws.js', async (orig) => ({ ...(await orig<typeof import('../../gateway/ws.js')>()), broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/runtime.js')>()),
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }),
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { startIMBridge, stopIMBridge } from '../imessage-bridge.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const OWNER = '+12025550102';
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const stored = (): Array<{ content: string }> => getDb().prepare('SELECT content FROM messages WHERE sender_id = ?').all(OWNER) as Array<{ content: string }>;

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
});
let chat: ReturnType<typeof fakeMessagesDb>;
beforeEach(() => {
  getDb().prepare('DELETE FROM messages').run();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_last_rowid', '100')").run();
  chat = fakeMessagesDb(chatPath, [OWNER]);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => { stopIMBridge(); vi.useRealTimers(); chat.close(); fs.rmSync(chatPath, { force: true }); });

const picture = (guid: string): void => {
  chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (101, ?, 0, ?, 1, 0, 0, ?)')
    .run('\uFFFC', (Date.now() - 978307200000) * 1e6, guid);
  chat.prepare('INSERT INTO chat_message_join VALUES (1, 101)').run();
};
const link = (filename: string | null): void => {
  chat.prepare('INSERT INTO attachment VALUES (1, ?, ?, ?, ?)').run(filename, 'image/jpeg', 'porch.jpg', 2048);
  chat.prepare('INSERT INTO message_attachment_join VALUES (101, 1)').run();
};
const polls = (n: number): Promise<unknown> => vi.advanceTimersByTimeAsync(5000 * n);

describe('a picture whose file is not there yet', () => {
  it('is delivered when the file is linked a moment later', async () => {
    picture('guid-late');
    startIMBridge(OWNER);
    await polls(1);
    expect(stored()).toHaveLength(0);
    const file = path.join(path.dirname(chatPath), 'porch.txt');
    fs.writeFileSync(file, 'the porch');
    chat.prepare('INSERT INTO attachment VALUES (1, ?, ?, ?, ?)').run(file, 'text/plain', 'porch.txt', 9);
    chat.prepare('INSERT INTO message_attachment_join VALUES (101, 1)').run();
    await polls(1);
    expect(stored()).toHaveLength(1);
    const copy = /Path: (.+)/.exec(stored()[0].content)![1];
    expect(fs.readFileSync(copy, 'utf8')).toBe('the porch');
  });

  it.each([['never named', 'porch.jpg', (): void => link(null)], ['never linked', 'a file', (): void => {}]])('%s: told after a minute as not arrived', async (name, words, arrive) => {
    picture(`guid-${name}`);
    arrive();
    startIMBridge(OWNER);
    await polls(3);
    expect(stored()).toHaveLength(0);
    await polls(12);
    expect(stored()).toHaveLength(1);
    expect(stored()[0].content).toContain(words);
    expect(stored()[0].content).toContain('never finished downloading');
  });
});
