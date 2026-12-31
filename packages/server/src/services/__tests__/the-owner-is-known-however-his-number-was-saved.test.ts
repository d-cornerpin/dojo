// The owner texts from his own phone and is the owner, whatever way an older Dojo saved his number, before and after
// the start that brings saved numbers to one form. imsg and osascript are mocks; chat.db is a small fake.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

vi.mock('../imessage-run.js', async (orig) => ({ ...(await orig<typeof import('../imessage-run.js')>()), getImsgPath: () => null, runMessagesProgram: vi.fn(async () => '') }));
vi.mock('../../gateway/ws.js', async (orig) => ({ ...(await orig<typeof import('../../gateway/ws.js')>()), broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({ ...(await orig<typeof import('../../agent/runtime.js')>()), getAgentRuntime: () => ({ handleMessage: async () => {} }) }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { startIMBridge, stopIMBridge } from '../imessage-bridge.js';
import { isOwnerIMessageRecipient } from '../safe-senders.js';
import { senderWakes } from '../channel-safe-senders.js';
import { rewriteSavedLists } from '../saved-number.js';
import { createContact } from '../../contacts/store.js';
import { chooseOwnerRecipient } from '../../../../../watchdog/src/owner-recipient.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const AMERICAN = '+12025550110', BRITISH = '+447700900123', DANISH = `+${['458', '555', '0100'].join('')}`;
const chats = [AMERICAN, BRITISH, DANISH];
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const set = (key: string, value: string): unknown => getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
const get = (key: string): string => (getDb().prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string }).value;
let row = 100;

/** A text from this phone, read by the bridge as it starts: the relation the message is stored with. */
async function textFrom(phone: string): Promise<string | undefined> {
  const rowid = ++row, words = `hello-${rowid}`;
  const chat = new Database(chatPath);
  chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)')
    .run(rowid, words, (Date.now() - 978307200000) * 1e6, `guid-${rowid}`);
  chat.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chats.indexOf(phone) + 1, rowid);
  chat.close();
  set('imessage_last_rowid', String(rowid - 1));
  startIMBridge('');
  const stored = (): { authorized: number; inbound_meta: string } | undefined =>
    getDb().prepare('SELECT authorized, inbound_meta FROM messages WHERE content LIKE ?').get(`%${words}%`) as never;
  for (let i = 0; i < 400 && !stored(); i++) await new Promise((r) => setTimeout(r, 25));
  stopIMBridge();
  return stored()?.authorized === 1 ? JSON.parse(stored()!.inbound_meta).relation : undefined;
}

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare("INSERT INTO twilio_numbers (number, is_default, sms_enabled, voice_enabled) VALUES ('+12025550199', 1, 1, 1)").run();
  // One household phone under two names, written two ways.
  createContact({ displayName: 'Pat Example', phones: ['(202) 555-0110'] }, null);
  createContact({ displayName: 'Sam Example', phones: [AMERICAN] }, null);
  fakeMessagesDb(chatPath, chats).close();
});
afterAll(() => { stopIMBridge(); fs.rmSync(chatPath, { force: true }); });

describe.each([
  ['(202) 555-0110', AMERICAN],
  ['1-202-555-0110', AMERICAN],
  ['01 202 555 0110', AMERICAN],
  [AMERICAN.replace('+1', '+'), AMERICAN],
  ['555-0110', AMERICAN],
  ['07700 900123', BRITISH],
  [BRITISH.replace('+44', '+44 (0)'), BRITISH],
  [DANISH.slice(1), DANISH],
])('the owner saved as %s', (saved, phone) => {
  it.each(['as it was saved', 'after the start, twice'])('is the owner %s', async (when) => {
    const entry = { address: saved, name: 'Owner', is_primary: true, sharing_level: 'open_book' };
    // An agent that was told to add the number may have put it on the list a second time.
    set('imessage_approved_senders', JSON.stringify([entry, { address: phone, name: 'Again', is_primary: false, sharing_level: 'cautious' }]));
    set('imessage_default_sender', saved);
    if (when !== 'as it was saved') { rewriteSavedLists(); rewriteSavedLists(); }
    expect(await textFrom(phone)).toBe('owner');
    if (saved !== '555-0110') {   // a number without its area code names him on iMessage only
      expect(isOwnerIMessageRecipient(phone)).toBe(true);
      expect(senderWakes('sms', null, phone)).toBe(true);
    }
    const list = JSON.parse(get('imessage_approved_senders')) as Array<{ address: string; is_primary: boolean }>;
    expect(chooseOwnerRecipient(list.map((e) => ({ ...e, is_primary: false })), get('imessage_default_sender'))).toBe(list[0].address);
  }, 20_000);
});
