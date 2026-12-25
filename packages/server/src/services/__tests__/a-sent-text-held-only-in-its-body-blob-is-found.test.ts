// A sent text held only in the row's attributedBody blob (text NULL) is still found as sent.
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../home.js';
import { messagesVerdictSince } from '../imessage-sent-check.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const PERSON = '+15550001111';
const WORDS = 'the café words that went';
const LONG_WORDS = 'é'.repeat(65); // 130 UTF-8 bytes, so the length needs the 0x81 marker
const sinceMs = 1734000000000;
const found = (to: string, words: string, since: number): boolean => messagesVerdictSince(to, words, since, true).state === 'sent';
const appleNs = (unixMs: number): number => (unixMs - 978307200000) * 1e6;

// The smallest sound typedstream blob: header bytes, the NSString marker, the bytes that lead to
// the '+' string value byte, the length (one byte, or 0x81 then two), the UTF-8 words, trailing bytes.
const bodyBlob = (words: string, declaredLength?: number): Buffer => {
  const bytes = Buffer.from(words, 'utf8');
  const length = declaredLength ?? bytes.length;
  const lengthBytes = length < 0x80
    ? Buffer.from([length])
    : Buffer.from([0x81, length & 0xff, (length >> 8) & 0xff]);
  return Buffer.concat([
    Buffer.from([0x04, 0x03, 0x84, 0x02, 0x10, 0x48]),
    Buffer.from('NSString', 'latin1'),
    Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]),
    lengthBytes,
    bytes,
    Buffer.from([0x86, 0x84]),
  ]);
};

const buildDb = (): void => {
  fakeMessagesDb(chatPath, [PERSON]).close();
};
const addBlobRow = (rowid: number, text: string | null, blob: Buffer | null, dateMs: number): void => {
  const db = new Database(chatPath);
  db.prepare('INSERT INTO message (ROWID, text, attributedBody, is_from_me, date) VALUES (?, ?, ?, ?, ?)').run(rowid, text, blob, 1, appleNs(dateMs));
  db.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(1, rowid);
  db.close();
};

beforeEach(() => { fs.rmSync(chatPath, { force: true }); buildDb(); });
afterAll(() => { fs.rmSync(chatPath, { force: true }); });

describe('a sent text held only in its body blob is found in the database', () => {
  it('a from-this-Mac row with text NULL and the words in its blob after sinceMs is "sent"', () => {
    addBlobRow(1, null, bodyBlob(WORDS), sinceMs + 60000);
    expect(found(PERSON, WORDS, sinceMs)).toBe(true);
  });

  it('the same row dated before sinceMs is not "sent"', () => {
    addBlobRow(1, null, bodyBlob(WORDS), sinceMs - 60000);
    expect(found(PERSON, WORDS, sinceMs)).toBe(false);
  });

  it('a blob holding other words is not this send', () => {
    addBlobRow(1, null, bodyBlob('other words'), sinceMs + 60000);
    expect(found(PERSON, WORDS, sinceMs)).toBe(false);
  });

  it('a blob whose declared length runs past its end is not this send and never throws', () => {
    addBlobRow(1, null, bodyBlob(WORDS, 200), sinceMs + 60000);
    expect(found(PERSON, WORDS, sinceMs)).toBe(false);
  });

  it('a 130-byte words string marked with 0x81 is found', () => {
    addBlobRow(1, null, bodyBlob(LONG_WORDS), sinceMs + 60000);
    expect(found(PERSON, LONG_WORDS, sinceMs)).toBe(true);
  });
});
