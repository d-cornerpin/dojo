// Where an agent's incoming files are stored, and the one writer of them: every door that accepts a file saves through here.

import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../logger.js';
import { homeDir } from '../home.js';
import { insideFolder } from '../techniques/technique-folder.js';
import { isHeic, convertHeicToJpeg } from '../agent/image-prep.js';

const logger = createLogger('upload');

export const UPLOAD_DIR = path.join(homeDir(), '.dojo', 'uploads');

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const PDF_TYPES = new Set(['application/pdf']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.webm', '.caf', '.amr']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.3gp']);
const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json', '.xml', '.js', '.ts', '.py', '.html', '.css', '.sh', '.yaml', '.yml', '.toml', '.env', '.tsx', '.jsx', '.sql', '.rs', '.go', '.java', '.rb', '.php', '.swift', '.kt', '.c', '.cpp', '.h', '.log']);

export interface UploadedFile {
  fileId: string;
  filename: string;
  mimeType: string;
  size: number;
  path: string;
  category: 'image' | 'pdf' | 'text' | 'office' | 'audio' | 'video' | 'unknown';
}

/** The agent's upload folder, or null when `agentId` (a URL param) would name a place outside the upload root. */
export function agentUploadDir(agentId: string): string | null {
  return insideFolder(UPLOAD_DIR, agentId);
}

export function ensureUploadDir(agentId: string): string | null {
  const dir = agentUploadDir(agentId);
  if (dir) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getFileCategory(mimeType: string, filename: string): UploadedFile['category'] {
  if (IMAGE_TYPES.has(mimeType)) return 'image';
  if (PDF_TYPES.has(mimeType)) return 'pdf';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  const ext = path.extname(filename).toLowerCase();
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (['.doc', '.docx', '.xls', '.xlsx', '.pptx'].includes(ext)) return 'office';
  if (mimeType.startsWith('text/')) return 'text';
  return 'unknown';
}

/** The type a file that arrived with none gets, from its category and its name. */
export function missingMimeType(category: 'audio' | 'video', filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (category === 'audio') return ext === '.wav' ? 'audio/wav' : ext === '.m4a' ? 'audio/mp4' : 'audio/mpeg';
  return ext === '.mov' ? 'video/quicktime' : 'video/mp4';
}

/** A file as stored for the chat: an iPhone photo becomes a JPEG beside it (one that cannot be converted stays an image, so the model is told it could not be processed); anything else is kept as it came. */
export async function storedUpload(filePath: string, filename: string, mimeType: string): Promise<Omit<UploadedFile, 'fileId'>> {
  if (isHeic(mimeType, filename)) {
    const jpg = `${filePath.replace(/\.(heic|heif)$/i, '')}.jpg`;
    try {
      await convertHeicToJpeg(filePath, jpg);
      const size = fs.statSync(jpg).size;
      fs.rmSync(filePath, { force: true });
      return { path: jpg, filename: `${filename.replace(/\.(heic|heif)$/i, '')}.jpg`, mimeType: 'image/jpeg', category: 'image', size };
    } catch (err) {
      logger.warn('A phone photo could not be converted; it is kept as it came', { filePath, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { path: filePath, filename, mimeType, category: isHeic(mimeType, filename) ? 'image' : getFileCategory(mimeType, filename), size: fs.statSync(filePath).size };
}

/** What a model is told when a file came with its message: the path it came from and how to read it. */
export function buildContentWithAttachments(text: string, attachments: Array<Pick<UploadedFile, 'fileId' | 'filename' | 'size' | 'path' | 'category'>>): string {
  const parts: string[] = [text];

  for (const att of attachments) {
    if (att.category === 'text' || att.category === 'unknown') {
      // Point the agent at the file path; it reads the full contents with file_read (no size cap).
      parts.push(`\n[File attached: ${att.filename} (${att.size} bytes)]\nPath: ${att.path}\nUse file_read with this path to read the file contents.`);
    } else if (att.category === 'office') {
      parts.push(`\n[Office file attached: ${att.filename} (${att.size} bytes), fileId: ${att.fileId}]\nPath: ${att.path}\nConvert to PDF or text for better analysis.`);
    } else if (att.category === 'audio') {
      // No provider takes audio in chat completions, so surface the fileId for transcribe_audio.
      parts.push(`\n[Audio attached: ${att.filename} (${att.size} bytes), fileId: ${att.fileId}]\nPath: ${att.path}\nTo hear what the user said, call transcribe_audio with attachment_id="${att.fileId}". The Path above is for forwarding the file (e.g. imessage_send).`);
    } else if (att.category === 'video') {
      // Same as audio: surface the fileId so the soundtrack can be transcribed; the path lets it forward the file.
      parts.push(`\n[Video attached: ${att.filename} (${att.size} bytes), fileId: ${att.fileId}]\nPath: ${att.path}\nTo transcribe the audio track, call transcribe_audio with attachment_id="${att.fileId}". To forward the file (e.g. imessage_send), use the Path above. If you have image_create, it can take this file in inputs (the Path above) for a picture or poster from it when its image model takes videos: just call it; if the model cannot, the call says so at once and for free.`);
    } else if (att.category === 'image') {
      // Persisted into the row before the model is known (it may change), so this text must not assert what
      // the model can perceive; visibility is decided at assemble time. It carries only what is true on every model.
      parts.push(`\n[Image attached: ${att.filename} (${att.size} bytes), fileId: ${att.fileId}]\nPath: ${att.path}\nIf your model supports vision, this image is shown to you in this message; otherwise a text description or notice appears instead. Do not open image files with file_read. To send or forward the file (e.g. imessage_send), use the Path above. If you have image_create, it can take this file in inputs (the Path above) for an SVG of it or a new picture when its image model takes pictures: just call it; if the model cannot, the call says so at once and for free. To use it as a reference image for video_create, pass attachment_id="${att.fileId}".`);
    } else if (att.category === 'pdf') {
      parts.push(`\n[PDF attached: ${att.filename} (${att.size} bytes), fileId: ${att.fileId}]\nPath: ${att.path}\nIf your model supports PDF input, the contents are shown to you in this message. To read the text yourself (or if no contents appear inline), call pdf_read with this Path (do NOT shell out to pdftotext/python). To forward the file (e.g. imessage_send), use the Path above. Other pdf_* tools (pdf_get_info, pdf_extract_pages, ...) also operate on the Path.`);
    }
  }

  return parts.join('\n');
}

/** The same for files that came by text. The pointers stand outside the sender's fence, so each carries the stored, cleaned name. */
export function buildContentWithTextedFiles(text: string, files: UploadedFile[]): string {
  return buildContentWithAttachments(text, files.map((f) => ({ ...f, filename: path.basename(f.path) })));
}

/** Places one incoming file under the agent's folder under a free name (a taken name takes the next number); null when `agentId` would escape the upload root. */
export function storeUnder(agentId: string, filename: string, write: (dest: string) => void, suffix = ''): string | null {
  const dir = ensureUploadDir(agentId);
  if (!dir) return null;
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  for (let n = Date.now(); ; n++) {
    const dest = path.join(dir, `${n}_${safeFilename}${suffix}`);
    try {
      write(dest);
      return dest;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

/** Save one incoming file under the agent's folder; null when `agentId` would escape the upload root. */
export async function saveUpload(agentId: string, filename: string, mimeType: string, bytes: Buffer): Promise<UploadedFile | null> {
  const dest = storeUnder(agentId, filename, (p) => fs.writeFileSync(p, bytes, { flag: 'wx' }));
  return dest === null ? null : { fileId: uuidv4(), ...await storedUpload(dest, filename, mimeType) };
}

/** Copy one file that is already on disk into the agent's folder, named as `saveUpload` names it; null when `agentId` would escape the upload root. */
export async function copyUpload(agentId: string, srcPath: string, filename: string, mimeType: string): Promise<UploadedFile | null> {
  const dest = storeUnder(agentId, filename, (p) => fs.copyFileSync(srcPath, p, fs.constants.COPYFILE_EXCL));
  return dest === null ? null : { fileId: uuidv4(), ...await storedUpload(dest, filename, mimeType) };
}
