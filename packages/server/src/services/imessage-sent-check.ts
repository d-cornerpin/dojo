// Answers "did these words reach Messages": did this Mac send the words, in this person's chat,
// at or after the given time. Any error answers false: unknown is never "sent".
import Database from 'better-sqlite3';
import { CHAT_DB_PATH } from './imessage-health.js';
import { sanitizeForIMessage } from './imessage-sanitize.js';
import { appleMessageDateToUnixMs } from './imessage-date.js';

export function textInMessagesSince(recipient: string, rawText: string, sinceMs: number): boolean {
  let chatDb: Database.Database | undefined;
  try {
    chatDb = new Database(CHAT_DB_PATH, { readonly: true, fileMustExist: true });
    const rows = chatDb.prepare(`
      SELECT m.date
      FROM message m
      JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      JOIN chat c ON c.ROWID = cmj.chat_id
      WHERE c.chat_identifier = ?
        AND m.is_from_me = 1
        AND m.text = ?
    `).all(recipient, sanitizeForIMessage(rawText)) as Array<{ date: number }>;
    return rows.some((row) => {
      const sentAtMs = appleMessageDateToUnixMs(row.date);
      return sentAtMs !== null && sentAtMs >= sinceMs;
    });
  } catch {
    return false;
  } finally {
    chatDb?.close();
  }
}
