// The two verdicts take the newest row sent from this Mac at or after the given time that carries the words or the
// file, from this person's chat first and any chat when theirs holds none, and answer `unknown` when nothing readable
// answers it; the yes-or-no question about a file looks in this person's chat only and answers false on any error.
import Database from 'better-sqlite3';
import path from 'node:path';
import { CHAT_DB_PATH } from './imessage-health.js';
import { sanitizeForIMessage } from './imessage-sanitize.js';
import { appleMessageDateToUnixMs } from './imessage-date.js';
import { messageWords } from './imessage-words.js';
import { addressesMatch } from './safe-senders.js';

type SentRow = {
  date: number;
  text: string | null;
  attributedBody: Buffer | null;
  transferName: string | null;
  isSent: number | null;
  error: number | null;
};

/** What Messages did with the newest row of a send since T: sent it, refused it with its error code, still holds
 *  it, or nothing was readable (no row, or the database would not open). */
export type MessagesVerdict = { state: 'sent' } | { state: 'pending' } | { state: 'failed'; error: number } | { state: 'unknown' };

// The one look-up all the questions share: the open, the chat join, the from-me filter and the date comparison;
// each caller passes only how a row matches its send. With no recipient the chat does not matter either; rows come back newest first.
function sentSince(recipient: string | undefined, sinceMs: number, matches: (row: SentRow) => boolean): SentRow[] {
  let chatDb: Database.Database | undefined;
  try {
    chatDb = new Database(CHAT_DB_PATH, { readonly: true, fileMustExist: true });
    // Messages may name a chat by another writing of the address the Dojo holds.
    chatDb.function('same_address', (a: unknown, b: unknown) => Number(addressesMatch(String(a), String(b))));
    const rows = chatDb.prepare(`
      SELECT m.date, m.text, m.attributedBody, m.is_sent AS isSent, m.error, a.transfer_name AS transferName
      FROM message m
      JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      JOIN chat c ON c.ROWID = cmj.chat_id
      LEFT JOIN message_attachment_join maj ON maj.message_id = m.ROWID
      LEFT JOIN attachment a ON a.ROWID = maj.attachment_id
      WHERE m.is_from_me = 1${recipient === undefined ? '' : ' AND c.ROWID IN (SELECT ROWID FROM chat WHERE same_address(chat_identifier, ?))'}
      ORDER BY m.date DESC
      LIMIT 200
    `).all(...(recipient === undefined ? [] : [recipient])) as SentRow[];
    return rows.filter((row) => {
      const sentAtMs = appleMessageDateToUnixMs(row.date);
      return sentAtMs !== null && sentAtMs >= sinceMs && matches(row);
    });
  } catch {
    return [];
  } finally {
    chatDb?.close();
  }
}

// The row test for words: exactly these words, once sanitized.
const wordsMatch = (rawText: string): (row: SentRow) => boolean => {
  const words = sanitizeForIMessage(rawText);
  return (row) => (row.text !== null || row.attributedBody !== null) && messageWords(row.text, row.attributedBody) === words;
};

// The row test for the file: the row carries exactly this file's name.
const fileNameMatch = (filePath: string): (row: SentRow) => boolean => {
  const name = path.basename(filePath).normalize('NFC');
  return (row) => row.transferName?.normalize('NFC') === name;
};

// A row Messages marked with an error did not go, so its file is sent again; a row not yet marked sent still counts.
export function fileInMessagesSince(recipient: string, filePath: string, sinceMs: number): boolean {
  return sentSince(recipient, sinceMs, (row) => (row.error ?? 0) === 0 && fileNameMatch(filePath)(row)).length > 0;
}

// The verdict step both verdict questions share: the newest row that matches the send has the last word. Another
// chat answers only when this person's holds no such row, and never with `theirChatOnly`.
const verdictOfNewest = (recipient: string, matches: (row: SentRow) => boolean, sinceMs: number, theirChatOnly = false): MessagesVerdict => {
  const row = sentSince(recipient, sinceMs, matches)[0] ?? (theirChatOnly ? undefined : sentSince(undefined, sinceMs, matches)[0]);
  if (!row) return { state: 'unknown' };
  const error = row.error ?? 0;
  if (error !== 0) return { state: 'failed', error };
  return row.isSent === 1 ? { state: 'sent' } : { state: 'pending' };
};

/** What Messages did with these words since T: the newest row of them has the last word. `theirChatOnly` is for the
 *  look before words go again: the same short words to somebody else are not this send. */
export function messagesVerdictSince(recipient: string, rawText: string, sinceMs: number, theirChatOnly = false): MessagesVerdict {
  return verdictOfNewest(recipient, wordsMatch(rawText), sinceMs, theirChatOnly);
}

/** What Messages did with this file since T: the newest row carrying its name has the last word. */
export function fileVerdictSince(recipient: string, filePath: string, sinceMs: number): MessagesVerdict {
  return verdictOfNewest(recipient, fileNameMatch(filePath), sinceMs);
}
