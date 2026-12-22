// Attachments: each file joined to a chat.db message is copied into `~/.dojo/uploads/<agentId>/` (HEIC to JPEG)
// as an `UploadedFile[]` in the shape the /upload route writes, so `injectAttachmentBlocks` reads it. Files that
// cannot be delivered are only mentioned by name in the message text; the U+FFFC placeholder is stripped.

import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../logger.js';
import Database from 'better-sqlite3';
import { isHeic } from '../agent/image-prep.js';
import { homeDir } from '../home.js';
import { type UploadedFile, agentUploadDir, copyUpload, getFileCategory, missingMimeType, IMAGE_TYPES, PDF_TYPES } from '../gateway/upload-store.js';

const logger = createLogger('imessage');

interface IMessageAttachmentRow {
  ROWID: number;
  filename: string | null;
  mime_type: string | null;
  transfer_name: string | null;
}

// Text files under `INLINE_TEXT_MAX_BYTES` are inlined.
const INLINE_TEXT_MAX_BYTES = 64 * 1024; // 64 KB per text file

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

interface MentionedAttachment {
  name: string;
  mimeType: string;
  size: number;
  reason: string; // short human-readable reason for the mention-only path
}

export interface ImessageAttachmentResult {
  uploadedFiles: UploadedFile[];   // image/PDF copied to disk, runtime injects as content blocks
  inlinedTextBlocks: string[];     // small text files read + framed for the message body
  mentionedAttachments: MentionedAttachment[]; // everything else, metadata only
}

function expandHomedir(p: string): string {
  if (p.startsWith('~/')) return path.join(homeDir(), p.slice(2));
  if (p === '~') return homeDir();
  return p;
}

export function stripAttachmentPlaceholder(text: string | null): string {
  return (text ?? '').replace(/\uFFFC/g, '').trim();
}

// Read-only probe for the poll loop: ready when the message has no attached files or every file exists on disk.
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

  if (rows.length === 0) return { ready: true };

  for (const row of rows) {
    if (!row.filename) continue; // attachment row exists but no path, skip it silently
    const srcPath = expandHomedir(row.filename);
    if (!fs.existsSync(srcPath)) {
      return {
        ready: false,
        reason: `attachment ${row.ROWID} not yet on disk: ${srcPath}`,
      };
    }
  }
  return { ready: true };
}

export function fetchImessageAttachments(
  chatDb: Database.Database,
  messageRowid: number,
  agentId: string,
): ImessageAttachmentResult {
  const rows = chatDb.prepare(`
    SELECT a.ROWID, a.filename, a.mime_type, a.transfer_name
    FROM message_attachment_join maj
    JOIN attachment a ON a.ROWID = maj.attachment_id
    WHERE maj.message_id = ?
    ORDER BY a.ROWID ASC
  `).all(messageRowid) as IMessageAttachmentRow[];

  const result: ImessageAttachmentResult = {
    uploadedFiles: [],
    inlinedTextBlocks: [],
    mentionedAttachments: [],
  };

  if (rows.length === 0) return result;

  if (!agentUploadDir(agentId)) return { ...result, mentionedAttachments: rows.map((row) => ({ name: row.transfer_name || (row.filename ? path.basename(row.filename) : `attachment ${row.ROWID}`), mimeType: (row.mime_type ?? '').toLowerCase() || 'application/octet-stream', size: 0, reason: 'agent id points outside the uploads folder' })) };

  for (const row of rows) {
    if (!row.filename) continue;
    const srcPath = expandHomedir(row.filename);

    if (!fs.existsSync(srcPath)) {
      logger.warn('iMessage attachment file missing on disk, skipping', {
        attachmentId: row.ROWID,
        srcPath,
      });
      continue;
    }

    const mimeType = (row.mime_type ?? '').toLowerCase();
    const displayName = row.transfer_name || path.basename(srcPath);
    const ext = path.extname(displayName).toLowerCase();

    let srcSize = 0;
    try { srcSize = fs.statSync(srcPath).size; } catch { /* leave 0 */ }

    try {
      if (isHeic(mimeType, displayName) || IMAGE_TYPES.has(mimeType) || PDF_TYPES.has(mimeType)) {
        const stored = copyUpload(agentId, srcPath, displayName, mimeType);
        if (stored?.category === 'image' || stored?.category === 'pdf') {
          result.uploadedFiles.push(stored);
          logger.info(`iMessage ${stored.category} attached`, { fileId: stored.fileId, displayName, size: stored.size });
        } else {
          result.mentionedAttachments.push({ name: displayName, mimeType, size: srcSize, reason: 'not processed' });
        }
        continue;
      }

      // Audio and video bytes are copied so the agent can route them through transcribe_audio; the store names the kind.
      const category = getFileCategory(mimeType, displayName);
      if (category === 'audio' || category === 'video') {
        const stored = copyUpload(agentId, srcPath, displayName, mimeType || missingMimeType(category, displayName));
        if (!stored) continue;
        result.uploadedFiles.push(stored);
        logger.info(`iMessage ${category} attached`, { fileId: stored.fileId, displayName, size: stored.size, mimeType: stored.mimeType });
        continue;
      }

      if (category === 'text') {
        if (srcSize > INLINE_TEXT_MAX_BYTES) {
          result.mentionedAttachments.push({
            name: displayName,
            mimeType: mimeType || `text/${ext.slice(1) || 'plain'}`,
            size: srcSize,
            reason: `text file too large to inline (${formatBytes(srcSize)}, cap ${formatBytes(INLINE_TEXT_MAX_BYTES)})`,
          });
          logger.info('iMessage text file too large, mentioning', { displayName, size: srcSize });
          continue;
        }
        try {
          const content = fs.readFileSync(srcPath, 'utf8');
          const header = `[Text file: ${displayName}: ${formatBytes(srcSize)}]`;
          const footer = `[end of ${displayName}]`;
          result.inlinedTextBlocks.push(`${header}\n${content}\n${footer}`);
          logger.info('iMessage text file inlined', { displayName, size: srcSize });
          continue;
        } catch (err) {
          result.mentionedAttachments.push({
            name: displayName,
            mimeType: mimeType || 'text/plain',
            size: srcSize,
            reason: `couldn't read as text (${err instanceof Error ? err.message : String(err)})`,
          });
          continue;
        }
      }

      // Anything else is mention only, no bytes copied: the filename, MIME type and size go in the message body.
      result.mentionedAttachments.push({
        name: displayName,
        mimeType: mimeType || 'application/octet-stream',
        size: srcSize,
        reason: 'format not yet deliverable to models: metadata only',
      });
      logger.info('iMessage attachment mentioned (not delivered)', {
        displayName, mimeType, size: srcSize,
      });
    } catch (err) {
      logger.warn('Failed to process iMessage attachment, mentioning instead', {
        displayName,
        mimeType,
        error: err instanceof Error ? err.message : String(err),
      });
      result.mentionedAttachments.push({
        name: displayName,
        mimeType: mimeType || 'application/octet-stream',
        size: srcSize,
        reason: `processing error (${err instanceof Error ? err.message : String(err)})`,
      });
    }
  }

  return result;
}

// When retries are exhausted the MODEL still gets an honest note that something was sent but never arrived. Run
// AFTER fetchImessageAttachments so files that did arrive are not duplicated. A stranger's files are named, never opened.
export function describeUnreadyAttachments(
  chatDb: Database.Database,
  messageRowid: number,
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

  const out: MentionedAttachment[] = [];
  for (const row of rows) {
    const srcPath = row.filename ? expandHomedir(row.filename) : null;
    if (!strangerReason && srcPath && fs.existsSync(srcPath)) continue;
    out.push({
      name: row.transfer_name || (srcPath ? path.basename(srcPath) : `attachment ${row.ROWID}`),
      mimeType: (row.mime_type ?? 'application/octet-stream').toLowerCase(),
      size: row.total_bytes ?? 0,
      reason: strangerReason ?? 'sent but never finished downloading to this Mac (iCloud sync); tell the sender it did not arrive and ask them to resend',
    });
  }
  return out;
}
