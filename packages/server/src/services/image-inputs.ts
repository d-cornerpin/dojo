// Reads image_create's arguments into one ask: the choices with their defaults, then the files to work from.
// The gate has already asked every named path as a share; this only says what each file is.
import path from 'node:path';
import * as effectFs from '../agent/effects/fs.js';
import { canonicalizeAgentPath, resolveRealPathHardened } from '../agent/path-resolve.js';
import { MIME_BY_EXT } from '../agent/tools/util.js';
import { PIXEL_SIZE, type ImageAsk } from './image-abilities.js';

export interface InputFile { path: string; real: string; mimeType: string; sizeBytes: number }   // real: the file the gate checked

/** The path to read an input from, later in the job: the same real file the gate checked, or a refusal if the name now leads elsewhere. */
export function checkedPath(f: InputFile): string {
  if (resolveRealPathHardened(f.path).path !== f.real) throw new Error(`The file at ${f.path} changed after it was given; call image_create again.`);
  return f.real;
}

type Read<T> = { ok: true } & T | { ok: false; error: string };

const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'];

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** One named file: present, and a picture or a video. */
function inputFile(raw: unknown): Read<{ file: InputFile }> {
  const named = String(raw);
  const at = canonicalizeAgentPath(named);
  if (!effectFs.existsSync(at) || !effectFs.statSync(at).isFile()) return { ok: false, error: `No file at ${named}.` };
  const name = path.basename(at);
  const mimeType = MIME_BY_EXT[path.extname(at).toLowerCase()] ?? 'application/octet-stream';
  if (mimeType.startsWith('audio/')) {
    return { ok: false, error: `${name} is a sound file, and the image model does not take sound. For the words in it, use transcribe_audio.` };
  }
  if (!mimeType.startsWith('image/') && !mimeType.startsWith('video/')) {
    return { ok: false, error: `${name} is not a picture or video. The image model takes PNG, JPEG, WEBP, HEIC and HEIF pictures and MP4, MOV, MPEG, WEBM, WMV, 3GP and FLV videos. Convert it first (for a picture, sips can) and pass the new file.` };
  }
  const sizeBytes = effectFs.statSync(at).size;
  return { ok: true, file: { path: at, real: resolveRealPathHardened(at).path, mimeType, sizeBytes } };
}

/** The tool's arguments as one ask, or the one sentence that says which file or link it cannot use. */
export function readImageAsk(args: Record<string, unknown>): Read<{ ask: ImageAsk }> {
  if (args.inputs !== undefined && !Array.isArray(args.inputs)) {
    return { ok: false, error: 'inputs must be a list of file paths, like ["/Users/you/Pictures/a.png"].' };
  }
  const files: InputFile[] = [];
  for (const raw of (args.inputs as unknown[] | undefined) ?? []) {
    const read = inputFile(raw);
    if (!read.ok) return read;
    files.push(read.file);
  }
  const youtube = text(args.youtube_link);
  if (youtube !== null) {
    let host = '';
    try { host = new URL(youtube).hostname.toLowerCase(); } catch { /* not a link */ }
    if (!YOUTUBE_HOSTS.includes(host)) return { ok: false, error: 'youtube_link takes a YouTube link only. Save other videos to a file and pass its path in inputs.' };
  }
  let mask: InputFile | null = null;
  if (text(args.mask) !== null) {
    const read = inputFile(text(args.mask));
    if (!read.ok) return read;
    if (read.file.mimeType !== 'image/png') return { ok: false, error: 'The mask must be a PNG file.' };
    mask = read.file;
  }
  const pictures = files.filter((f) => f.mimeType.startsWith('image/'));
  const videos = files.filter((f) => f.mimeType.startsWith('video/'));
  const workingFrom = files.length > 0 || youtube !== null;
  const task = text(args.task) ?? 'make';
  return { ok: true, ask: {
    format: text(args.format),
    effort: text(args.effort) ?? 'normal',
    transparent: args.transparent === true,
    // A mask edit keeps the picture's own size.
    size: mask ? null : text(args.size),
    // Square only when drawing from words alone at a named size; inputs or a size in pixels set the shape unless one
    // is asked, and work on given pictures (a mask edit, upscale, layers, cut_out, map) always keeps it.
    aspectRatio: mask || task !== 'make' ? null : text(args.aspect_ratio) ?? (workingFrom || PIXEL_SIZE.test(text(args.size) ?? '') ? null : '1:1'),
    task,
    webSearch: args.web_search === true,
    pictures, videos, mask, youtube,
  } };
}
