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
const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json', '.xml', '.js', '.ts', '.py', '.html', '.css', '.sh', '.yaml', '.yml', '.toml', '.env', '.tsx', '.jsx', '.sql', '.rs', '.go', '.java', '.rb', '.php', '.swift', '.kt', '.c', '.cpp', '.h']);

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

/** A file as stored for the chat: an iPhone photo becomes a JPEG beside it; anything else is kept as it came. */
export function storedUpload(filePath: string, filename: string, mimeType: string): Omit<UploadedFile, 'fileId'> {
  if (isHeic(mimeType, filename)) {
    const jpg = `${filePath.replace(/\.(heic|heif)$/i, '')}.jpg`;
    try {
      convertHeicToJpeg(filePath, jpg);
      const size = fs.statSync(jpg).size;
      fs.rmSync(filePath, { force: true });
      return { path: jpg, filename: `${filename.replace(/\.(heic|heif)$/i, '')}.jpg`, mimeType: 'image/jpeg', category: 'image', size };
    } catch (err) {
      logger.warn('A phone photo could not be converted; it is kept as it came', { filePath, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { path: filePath, filename, mimeType, category: getFileCategory(mimeType, filename), size: fs.statSync(filePath).size };
}

/** Places one incoming file under the agent's folder under a free name (a taken name takes the next number); null when `agentId` would escape the upload root. */
function storeUnder(agentId: string, filename: string, write: (dest: string) => void): string | null {
  const dir = ensureUploadDir(agentId);
  if (!dir) return null;
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  for (let n = Date.now(); ; n++) {
    const dest = path.join(dir, `${n}_${safeFilename}`);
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
  return dest === null ? null : { fileId: uuidv4(), ...storedUpload(dest, filename, mimeType) };
}

/** Copy one file that is already on disk into the agent's folder, named as `saveUpload` names it; null when `agentId` would escape the upload root. */
export function copyUpload(agentId: string, srcPath: string, filename: string, mimeType: string): UploadedFile | null {
  const dest = storeUnder(agentId, filename, (p) => fs.copyFileSync(srcPath, p, fs.constants.COPYFILE_EXCL));
  return dest === null ? null : { fileId: uuidv4(), ...storedUpload(dest, filename, mimeType) };
}