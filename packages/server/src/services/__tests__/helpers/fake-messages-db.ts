// A tiny fake chat.db for the iMessage tests: the five Messages tables the bridge reads, one chat row per identifier, ROWID 1, 2, 3 in the order given.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export function fakeMessagesDb(chatPath: string, chatIds: string[]): Database.Database {
  fs.mkdirSync(path.dirname(chatPath), { recursive: true });
  const chat = new Database(chatPath);
  chat.exec(`
    CREATE TABLE message(ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, is_from_me INTEGER, date INTEGER, cache_has_attachments INTEGER, associated_message_type INTEGER, item_type INTEGER, guid TEXT, is_sent INTEGER NOT NULL DEFAULT 1, error INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE chat(ROWID INTEGER PRIMARY KEY, chat_identifier TEXT);
    CREATE TABLE chat_message_join(chat_id INTEGER, message_id INTEGER);
    CREATE TABLE message_attachment_join(message_id INTEGER, attachment_id INTEGER);
    CREATE TABLE attachment(ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT, total_bytes INTEGER);
  `);
  const addChat = chat.prepare('INSERT INTO chat (ROWID, chat_identifier) VALUES (?, ?)');
  chatIds.forEach((chatId, rowid) => addChat.run(rowid + 1, chatId));
  return chat;
}
