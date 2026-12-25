// One answer for each question a received file raises: the name it gets (safeAttachmentName) and where its
// bytes land, with a hint of what reads them (saveReceivedAttachment). A sender-chosen name is reduced to
// one that stays in its folder: the default save path joins the uploads dir with it, and `path.join`
// resolves `..` and absolute parts; an explicit `save_path` skips the join. A leaf module on purpose: the
// mail tool modules import it, not each other.

import path from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { ensureUploadDir, getFileCategory } from '../gateway/upload-store.js';
import { canonicalizeAgentPath } from '../agent/path-resolve.js';

/** Final path component of a sender-chosen name, control characters dropped; empty or `..` gives `fallback`. */
export function safeAttachmentName(name: string | undefined, fallback: string): string {
  if (name === undefined) return fallback;
  // Backslashes first: a Windows-style `a\b\c.txt` must not survive basename() whole.
  const base = path.basename(name.replace(/\\/g, '/'));
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

/** The first free of `<dir>/<fileName>`, `name-2.ext`, ..., so a new file never takes the place of an earlier one. */
export function firstFreePath(dir: string, fileName: string): string {
  const ext = path.extname(fileName);
  let free = path.join(dir, fileName);
  for (let n = 2; existsSync(free); n++) free = path.join(dir, `${path.basename(fileName, ext)}-${n}${ext}`);
  return free;
}

/** Where a received file lands: `save_path` (canonicalized) when given, else a free name in
 * `<home>/.dojo/uploads/<agentId>`.
 * Returns the saved path and the tool hint naming what reads it. */
export function saveReceivedAttachment(agentId: string, fileName: string, bytes: Buffer, savePath?: string): { outPath: string; hint: string } {
  let outPath: string;
  if (savePath) {
    outPath = canonicalizeAgentPath(savePath);
  } else {
    // The uploads dir is the agent's own artifact dir (in the file_read grant), so transcribe_audio can
    // read an audio attachment by path with no extra move step.
    const uploadsDir = ensureUploadDir(agentId);
    if (!uploadsDir) throw new Error(`The agent id "${agentId}" names no upload folder`);
    outPath = firstFreePath(uploadsDir, fileName);
  }
  writeFileSync(outPath, bytes);
  const ext = path.extname(outPath).toLowerCase();
  const category = getFileCategory('', outPath);
  const isImage = ['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext);
  if (category === 'audio' || category === 'video') return { outPath, hint: `Use transcribe_audio with path="${outPath}" to get the spoken content as text.` };
  if (isImage) return { outPath, hint: `Use show_to_user with this path to attach the image to your reply, or screen_screenshot / vision tools to interpret it.` };
  if (ext === '.docx' || ext === '.xlsx') return { outPath, hint: `Use the Office tools on this file with path="${outPath}": office_read_word_document / office_get_spreadsheet_range to read it, the office edit tools to change it.` };
  return { outPath, hint: `Use file_read or show_to_user with this path.` };
}
