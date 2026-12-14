// Whether words a text send may have handed to Messages are found in its database: a from-this-Mac row
// of those exact words in this person's chat, dated at or after the given time, and only then "sent".
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../home.js';
import { textInMessagesSince } from '../imessage-sent-check.js';

const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const PERSON = '+15550001111';
const OTHER = '+15550002222';
const WORDS = 'the words that went';
const sinceMs = 1734000000000;
const appleNs = (unixMs: number): number => (unixMs - 978307200000) * 1e6;

const buildDb = (): void => {
  fs.mkdirSync(path.dirname(chatPath), { recursive: true });
  const db = new Database(chatPath);
  db.exec(`
    CREATE TABLE message(ROWID INTEGER PRIMARY KEY, text TEXT, is_from_me INTEGER, date INTEGER);
    CREATE TABLE chat(ROWID INTEGER PRIMARY KEY, chat_identifier TEXT);
    CREATE TABLE chat_message_join(chat_id INTEGER, message_id INTEGER);
  `);
  db.prepare('INSERT INTO chat VALUES (1, ?)').run(PERSON);
  db.prepare('INSERT INTO chat VALUES (2, ?)').run(OTHER);
  db.close();
};
const addRow = (rowid: number, text: string, isFromMe: number, chatId: number, dateMs: number): void => {
  const db = new Database(chatPath);
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(rowid, text, isFromMe, appleNs(dateMs));
  db.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chatId, rowid);
  db.close();
};

beforeEach(() => { fs.rmSync(chatPath, { force: true }); buildDb(); });
afterAll(() => { fs.rmSync(chatPath, { force: true }); });

describe('words sent by Messages are found in its database', () => {
  it('a from-this-Mac row of the words in the person chat after sinceMs is "sent"', () => {
    addRow(1, WORDS, 1, 1, sinceMs + 60000);
    expect(textInMessagesSince(PERSON, WORDS, sinceMs)).toBe(true);
  });

  it('the same row dated before sinceMs is not "sent"', () => {
    addRow(1, WORDS, 1, 1, sinceMs - 60000);
    expect(textInMessagesSince(PERSON, WORDS, sinceMs)).toBe(false);
  });

  it('the same words received from the person are not a send', () => {
    addRow(1, WORDS, 0, 1, sinceMs + 60000);
    expect(textInMessagesSince(PERSON, WORDS, sinceMs)).toBe(false);
  });

  it('the same words in another person chat are not this send', () => {
    addRow(1, WORDS, 1, 2, sinceMs + 60000);
    expect(textInMessagesSince(PERSON, WORDS, sinceMs)).toBe(false);
  });

  it('other words are not this send', () => {
    addRow(1, 'other words', 1, 1, sinceMs + 60000);
    expect(textInMessagesSince(PERSON, WORDS, sinceMs)).toBe(false);
  });

  it('with no chat.db file the answer is false and nothing throws', () => {
    fs.rmSync(chatPath, { force: true });
    expect(textInMessagesSince(PERSON, WORDS, sinceMs)).toBe(false);
  });
});
