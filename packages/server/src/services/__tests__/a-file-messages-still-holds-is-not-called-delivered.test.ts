// A file Messages still has as pending is told as held, not delivered, and not handed over again. The person's
// own chat answers for it: a same-named file that went to another chat proves nothing.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => '/stand-in/imsg',
  runMessagesProgram: runMock,
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { sendIMessageWithAttachments } from '../imessage-bridge.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const PERSON = '+12025550198';
const OTHER = '+12025550199';
const appleNs = (unixMs: number): number => (unixMs - 978307200000) * 1e6;

describe('a file Messages still holds', () => {
  it('is held, not delivered, and sent once, though another chat has one of that name that went', async () => {
    runMigrations();
    getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
      .run(JSON.stringify([{ address: PERSON, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
    const file = path.join(homeDir(), '.dojo', 'uploads', 'agent-x', 'film.mov');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'MOV');
    const chat = fakeMessagesDb(path.join(homeDir(), 'Library', 'Messages', 'chat.db'), [PERSON, OTHER]);
    const row = (id: number, chatId: number, isSent: number, dateMs: number): void => {
      chat.prepare('INSERT INTO message (ROWID, is_from_me, date, is_sent) VALUES (?, 1, ?, ?)').run(id, appleNs(dateMs), isSent);
      chat.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chatId, id);
      chat.prepare('INSERT INTO attachment (ROWID, transfer_name) VALUES (?, ?)').run(id, 'film.mov');
      chat.prepare('INSERT INTO message_attachment_join VALUES (?, ?)').run(id, id);
    };
    runMock.mockImplementation(async () => {
      row(1, 1, 0, Date.now());
      row(2, 2, 1, Date.now() + 1000);
      return '';
    });

    const sent = await sendIMessageWithAttachments(PERSON, '', [file]);
    chat.close();

    expect(sent).toMatchObject({ ok: false, sentFiles: [], heldFiles: [file], fileWhy: null });
    expect(runMock).toHaveBeenCalledTimes(1);
  }, 20_000);
});
