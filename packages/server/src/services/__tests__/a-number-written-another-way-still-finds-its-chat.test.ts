// The look before words go again finds the person's chat however their number was written, and takes the same
// words in somebody else's chat for no send of theirs.
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';
import { messagesVerdictSince } from '../imessage-sent-check.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const sinceMs = 1734000000000;

beforeEach(() => {
  fs.rmSync(chatPath, { force: true });
  const db = fakeMessagesDb(chatPath, ['+12025550110', '+15550002222']);
  db.prepare('INSERT INTO message (ROWID, text, is_from_me, date) VALUES (1, ?, 1, ?)').run('yes', (sinceMs + 1000 - 978307200000) * 1e6);
  db.prepare('INSERT INTO chat_message_join VALUES (1, 1)').run();
  db.close();
});
afterAll(() => { fs.rmSync(chatPath, { force: true }); });

describe('a number written another way still finds its chat', () => {
  it('a number saved with brackets and spaces reads its own chat', () => {
    expect(messagesVerdictSince('(202) 555-0110', 'yes', sinceMs, true).state).toBe('sent');
  });

  it('the same short words to somebody else do not count', () => {
    expect(messagesVerdictSince('+15550003333', 'yes', sinceMs, true).state).toBe('unknown');
  });
});
