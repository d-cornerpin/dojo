// Attachments: each file joined to a chat.db message is copied into `~/.dojo/uploads/<agentId>/` (HEIC to JPEG)
// as an `UploadedFile[]` in the shape the /upload route writes. A file that is not on this Mac or could not be
// copied is only mentioned by name in the message text; the U+FFFC placeholder is stripped.

import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../logger.js';
import Database from 'better-sqlite3';
import { expandTilde } from '../agent/path-resolve.js';
import { type UploadedFile, copyUpload, getFileCategory, missingMimeType } from '../gateway/upload-store.js';
import { guessMimeType } from './email-attachments.js';

const logger = createLogger('imessage');

interface IMessageAttachmentRow {
  ROWID: number;
  filename: string | null;
  mime_type: string | null;
  transfer_name: string | null;
}

interface MentionedAttachment {
  name: string;
  mimeType: string;
  size: number;
  reason: string; // why its contents are not here
}

export interface ImessageAttachmentResult {
  uploadedFiles: UploadedFile[];
  mentionedAttachments: MentionedAttachment[];
}

export function stripAttachmentPlaceholder(text: string | null): string {
  return (text ?? '').replace(/\uFFFC/g, '').trim();
}

// Read-only probe for a message flagged as having files: ready when each is linked to it, named and on disk.
export function isMessageAttachmentReady(
  chatDb: Database.Database,
  messageRowid: number,
): { ready: true } | { ready: false; reason: string } {
  const rows = chatDb.prepare(`
    SELECT a.ROWID, a.filename
    FROM message_attachment_join maj
    JOIN attachment a ON a.ROWID = maj.attachment_id
    WHERE maj.message_id = ?
  `).all(messageRowid) as Array<{ ROWID: number; filename: string | null }>;

  if (rows.length === 0) return { ready: false, reason: 'no attachment is linked to the message yet' };

  for (const row of rows) {
    if (!row.filename) return { ready: false, reason: `attachment ${row.ROWID} has no file name yet` };
    const srcPath = expandTilde(row.filename);
    if (!fs.existsSync(srcPath)) {
      return {
        ready: false,
        reason: `attachment ${row.ROWID} not yet on disk: ${srcPath}`,
      };
    }
  }
  return { ready: true };
}

export async function fetchImessageAttachments(
  chatDb: Database.Database,
  messageRowid: number,
  agentId: string,
): Promise<ImessageAttachmentResult> {
  const rows = chatDb.prepare(`
    SELECT a.ROWID, a.filename, a.mime_type, a.transfer_name
    FROM message_attachment_join maj
    JOIN attachment a ON a.ROWID = maj.attachment_id
    WHERE maj.message_id = ?
    ORDER BY a.ROWID ASC
  `).all(messageRowid) as IMessageAttachmentRow[];

  const result: ImessageAttachmentResult = { uploadedFiles: [], mentionedAttachments: [] };
  for (const row of rows) {
    if (!row.filename) continue;
    const srcPath = expandTilde(row.filename);
    const name = row.transfer_name || path.basename(srcPath);
    if (name.endsWith('.pluginPayloadAttachment')) continue;   // the preview of a link, not a file they sent

    if (!fs.existsSync(srcPath)) {
      logger.warn('iMessage attachment file missing on disk, skipping', {
        attachmentId: row.ROWID,
        srcPath,
      });
      continue;
    }

    const given = (row.mime_type ?? '').toLowerCase();
    const category = getFileCategory(given, name);
    const mimeType = given || (category === 'audio' || category === 'video' ? missingMimeType(category, name) : guessMimeType(name));
    let reason = 'it could not be stored';
    try {
      const stored = await copyUpload(agentId, srcPath, name, mimeType);
      if (stored) {
        result.uploadedFiles.push(stored);
        logger.info(`iMessage ${stored.category} attached`, { fileId: stored.fileId, name, size: stored.size, mimeType: stored.mimeType });
        continue;
      }
    } catch (err) {
      reason = `it could not be copied (${err instanceof Error ? err.message : String(err)})`;
    }
    logger.warn('iMessage attachment not stored, mentioning it instead', { name, mimeType, reason });
    result.mentionedAttachments.push({ name, mimeType, size: fs.statSync(srcPath, { throwIfNoEntry: false })?.size ?? 0, reason });
  }

  return result;
}

// The MODEL gets an honest note for every file that was sent but is not on this Mac. Run AFTER
// fetchImessageAttachments so files that did arrive are not listed twice. A stranger's files are named, never opened.
// `flagged`: the message says it has files, so one with none linked to it still says something was sent.
export function describeUnreadyAttachments(
  chatDb: Database.Database,
  messageRowid: number,
  flagged: boolean,
  strangerReason?: string,
): MentionedAttachment[] {
  const rows = chatDb.prepare(`
    SELECT a.ROWID, a.filename, a.mime_type, a.transfer_name, a.total_bytes
    FROM message_attachment_join maj
    JOIN attachment a ON a.ROWID = maj.attachment_id
    WHERE maj.message_id = ?
    ORDER BY a.ROWID ASC
  `).all(messageRowid) as Array<{
    ROWID: number;
    filename: string | null;
    mime_type: string | null;
    transfer_name: string | null;
    total_bytes: number | null;
  }>;

  const reason = strangerReason ?? 'sent but never finished downloading to this Mac (iCloud sync); tell the sender it did not arrive and ask them to resend';
  if (rows.length === 0 && flagged) return [{ name: 'a file', mimeType: 'application/octet-stream', size: 0, reason }];

  const out: MentionedAttachment[] = [];
  for (const row of rows) {
    const srcPath = row.filename ? expandTilde(row.filename) : null;
    if (!strangerReason && srcPath && fs.existsSync(srcPath)) continue;
    out.push({
      name: row.transfer_name || (srcPath ? path.basename(srcPath) : `attachment ${row.ROWID}`),
      mimeType: (row.mime_type ?? 'application/octet-stream').toLowerCase(),
      size: row.total_bytes ?? 0,
      reason,
    });
  }
  return out;
}
