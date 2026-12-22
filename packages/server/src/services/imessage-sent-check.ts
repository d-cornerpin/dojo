// Answers "did these words reach Messages": did this Mac send the words, in this person's chat,
// at or after the given time. Any error answers false: unknown is never "sent".
import Database from 'better-sqlite3';
import { CHAT_DB_PATH } from './imessage-health.js';
import { sanitizeForIMessage } from './imessage-sanitize.js';
import { appleMessageDateToUnixMs } from './imessage-date.js';
import { messageWords } from './imessage-words.js';

export function textInMessagesSince(recipient: string, rawText: string, sinceMs: number): boolean {
  let chatDb: Database.Database | undefined;
  try {
    chatDb = new Database(CHAT_DB_PATH, { readonly: true, fileMustExist: true });
    const rows = chatDb.prepare(`
      SELECT m.date, m.text, m.attributedBody
      FROM message m
      JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      JOIN chat c ON c.ROWID = cmj.chat_id
      WHERE c.chat_identifier = ?
        AND m.is_from_me = 1
        AND (m.text IS NOT NULL OR m.attributedBody IS NOT NULL)
      ORDER BY m.date DESC
      LIMIT 200
    `).all(recipient) as Array<{ date: number; text: string | null; attributedBody: Buffer | null }>;
    const words = sanitizeForIMessage(rawText);
    return rows.some((row) => {
      const sentAtMs = appleMessageDateToUnixMs(row.date);
      return sentAtMs !== null && sentAtMs >= sinceMs && messageWords(row.text, row.attributedBody) === words;
    });
  } catch {
    return false;
  } finally {
    chatDb?.close();
  }
}
