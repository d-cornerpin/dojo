// Messages can write an attachment's row before it names the file. A picture sent that way is still told to the
// agent as not arrived, so it can ask for it again. chat.db is a tiny fake under the test home.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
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
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_last_rowid', '100')").run();
  const chat = fakeMessagesDb(chatPath, [OWNER]);
  chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (101, ?, 0, ?, 1, 0, 0, ?)')
    .run('\uFFFC', (Date.now() - 978307200000) * 1e6, 'guid-unnamed-101');
  chat.prepare('INSERT INTO chat_message_join VALUES (1, 101)').run();
  chat.prepare('INSERT INTO attachment VALUES (1, NULL, ?, ?, ?)').run('image/jpeg', 'porch.jpg', 2048);
  chat.prepare('INSERT INTO message_attachment_join VALUES (101, 1)').run();
  chat.close();
});
afterAll(() => { stopIMBridge(); fs.rmSync(chatPath, { force: true }); });

describe('a picture with no file name yet', () => {
  it('reaches the agent as a file that never arrived', async () => {
    startIMBridge(OWNER);
    const end = Date.now() + 8000;
    while (stored().length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    expect(stored()).toHaveLength(1);
    expect(stored()[0].content).toContain('porch.jpg');
    expect(stored()[0].content).toContain('never finished downloading');
  }, 15000);
});
