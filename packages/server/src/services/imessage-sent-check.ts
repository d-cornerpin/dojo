// Answers "did this Mac send X to this person since T": the words or the file must be in this person's chat,
// in a row sent from this Mac, at or after the given time. Any error answers false: unknown is never "sent".
import Database from 'better-sqlite3';
import path from 'node:path';
import { CHAT_DB_PATH } from './imessage-health.js';
import { sanitizeForIMessage } from './imessage-sanitize.js';
import { appleMessageDateToUnixMs } from './imessage-date.js';
import { messageWords } from './imessage-words.js';

type SentRow = { date: number; text: string | null; attributedBody: Buffer | null; transferName: string | null };

// The one look-up both questions share: the open, the chat join, the from-me filter and the date comparison;
// each caller passes only how a row matches its send, the words or the attachment name.
function sentSince(recipient: string, sinceMs: number, matches: (row: SentRow) => boolean): boolean {
  let chatDb: Database.Database | undefined;
  try {
    chatDb = new Database(CHAT_DB_PATH, { readonly: true, fileMustExist: true });
    const rows = chatDb.prepare(`
      SELECT m.date, m.text, m.attributedBody, a.transfer_name AS transferName
      FROM message m
      JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      JOIN chat c ON c.ROWID = cmj.chat_id
      LEFT JOIN message_attachment_join maj ON maj.message_id = m.ROWID
      LEFT JOIN attachment a ON a.ROWID = maj.attachment_id
      WHERE c.chat_identifier = ?
        AND m.is_from_me = 1
      ORDER BY m.date DESC
      LIMIT 200
    `).all(recipient) as SentRow[];
    return rows.some((row) => {
      const sentAtMs = appleMessageDateToUnixMs(row.date);
      return sentAtMs !== null && sentAtMs >= sinceMs && matches(row);
    });
  } catch {
    return false;
  } finally {
    chatDb?.close();
  }
}

export function textInMessagesSince(recipient: string, rawText: string, sinceMs: number): boolean {
  const words = sanitizeForIMessage(rawText);
  return sentSince(recipient, sinceMs, (row) =>
    (row.text !== null || row.attributedBody !== null) && messageWords(row.text, row.attributedBody) === words);
}

export function fileInMessagesSince(recipient: string, filePath: string, sinceMs: number): boolean {
  return sentSince(recipient, sinceMs, (row) =>
    row.transferName?.normalize('NFC') === path.basename(filePath).normalize('NFC'));
}
