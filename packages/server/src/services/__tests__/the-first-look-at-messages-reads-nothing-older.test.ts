// iMessage switched on before the Mac lets the Dojo read Messages: once it may, only texts that come after that are
// taken, and the old ones never reach the agent.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: vi.fn(async () => ''),
}));
vi.mock('../../gateway/ws.js', async (orig) => ({ ...(await orig<typeof import('../../gateway/ws.js')>()), broadcast: vi.fn() }));
const wake = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/runtime.js')>()),
  getAgentRuntime: () => ({ handleMessage: wake }),
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { startIMBridge, stopIMBridge } from '../imessage-bridge.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const OWNER = '+12025550102';
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const cursor = (): string | undefined =>
  (getDb().prepare("SELECT value FROM config WHERE key = 'imessage_last_rowid'").get() as { value: string } | undefined)?.value;
const texts = (): string[] => (getDb().prepare('SELECT content FROM messages WHERE sender_id = ?').all(OWNER) as Array<{ content: string }>).map((r) => r.content);
const poll = (): Promise<unknown> => vi.advanceTimersByTimeAsync(5000);

beforeAll(() => {
  runMigrations();
  getDb().prepare(`INSERT INTO agents (id, name, status, config, classification) VALUES ('primary', 'Primary', 'idle', '{}', 'sensei')`).run();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
});
beforeEach(() => {
  getDb().prepare("DELETE FROM config WHERE key = 'imessage_last_rowid'").run();
  fs.rmSync(chatPath, { force: true });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => { stopIMBridge(); vi.useRealTimers(); fs.rmSync(chatPath, { force: true }); });

const text = (chat: ReturnType<typeof fakeMessagesDb>, id: number, words: string): void => {
  chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)')
    .run(id, words, (Date.now() - 978307200000) * 1e6, `guid-first-${words}`);
  chat.prepare('INSERT INTO chat_message_join VALUES (1, ?)').run(id);
};

describe('Messages can be read for the first time while the bridge runs', () => {
  it.each([['old texts', 3], ['no text yet', 0]])('with %s, only what comes after is taken', async (_name, old) => {
    startIMBridge(OWNER);
    await poll();
    expect(cursor()).toBeUndefined();
    const chat = fakeMessagesDb(chatPath, [OWNER]);
    for (let id = 1; id <= old; id++) text(chat, id, `before-${id}`);
    await poll();
    expect(cursor()).toBe(String(old));
    text(chat, old + 1, `after-${old}`);
    chat.close();
    await poll();
    const seen = texts().join('\n');
    expect(seen).not.toContain('before-');
    expect(seen).toContain(`after-${old}`);
  });
});
