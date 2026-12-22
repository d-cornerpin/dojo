// Whether a file a send may have handed to Messages is found in its database: a from-this-Mac row
// with an attachment of that name in this person's chat, dated at or after the given time, and only then "sent".
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../home.js';
import { fileInMessagesSince } from '../imessage-sent-check.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const PERSON = '+15550001111';
const OTHER = '+15550002222';
const FILE = '/uploads/photo.heic';
const NAME = 'photo.heic';
const sinceMs = 1734000000000;
const appleNs = (unixMs: number): number => (unixMs - 978307200000) * 1e6;

const buildDb = (): void => {
  fakeMessagesDb(chatPath, [PERSON, OTHER]).close();
};
const addRow = (rowid: number, attachmentName: string, isFromMe: number, chatId: number, dateMs: number): void => {
  const db = new Database(chatPath);
  db.prepare('INSERT INTO message (ROWID, is_from_me, date) VALUES (?, ?, ?)').run(rowid, isFromMe, appleNs(dateMs));
  db.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chatId, rowid);
  db.prepare('INSERT INTO attachment (ROWID, transfer_name) VALUES (?, ?)').run(rowid, attachmentName);
  db.prepare('INSERT INTO message_attachment_join VALUES (?, ?)').run(rowid, rowid);
  db.close();
};

beforeEach(() => { fs.rmSync(chatPath, { force: true }); buildDb(); });
afterAll(() => { fs.rmSync(chatPath, { force: true }); });

describe('a file sent by Messages is found in its database', () => {
  it('a from-this-Mac row with that attachment name in the person chat after sinceMs is "sent"', () => {
    addRow(1, NAME, 1, 1, sinceMs + 60000);
    expect(fileInMessagesSince(PERSON, FILE, sinceMs)).toBe(true);
  });

  it('a stored name written with separate accents matches a path name of single signs', () => {
    addRow(1, 're\u0301sume\u0301.pdf', 1, 1, sinceMs + 60000);
    expect(fileInMessagesSince(PERSON, '/uploads/r\u00e9sum\u00e9.pdf', sinceMs)).toBe(true);
  });

  it('the same row dated before sinceMs is not "sent"', () => {
    addRow(1, NAME, 1, 1, sinceMs - 60000);
    expect(fileInMessagesSince(PERSON, FILE, sinceMs)).toBe(false);
  });

  it('the same name received from the person is not a send', () => {
    addRow(1, NAME, 0, 1, sinceMs + 60000);
    expect(fileInMessagesSince(PERSON, FILE, sinceMs)).toBe(false);
  });

  it('the same name in another person chat is not this send', () => {
    addRow(1, NAME, 1, 2, sinceMs + 60000);
    expect(fileInMessagesSince(PERSON, FILE, sinceMs)).toBe(false);
  });

  it('another file name is not this send', () => {
    addRow(1, 'other.heic', 1, 1, sinceMs + 60000);
    expect(fileInMessagesSince(PERSON, FILE, sinceMs)).toBe(false);
  });

  it('a row Messages marked with an error is not "sent", its file goes again', () => {
    addRow(1, NAME, 1, 1, sinceMs + 60000);
    const db = new Database(chatPath);
    db.prepare('UPDATE message SET error = 22 WHERE ROWID = 1').run();
    db.close();
    expect(fileInMessagesSince(PERSON, FILE, sinceMs)).toBe(false);
  });

  it('with no chat.db file the answer is false and nothing throws', () => {
    fs.rmSync(chatPath, { force: true });
    expect(fileInMessagesSince(PERSON, FILE, sinceMs)).toBe(false);
  });
});
