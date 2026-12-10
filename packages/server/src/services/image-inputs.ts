// Reads image_create's arguments into one ask: the choices with their defaults, then the files to work from.
// The gate has already asked every named path as a share; this only says what each file is.
import path from 'node:path';
import * as effectFs from '../agent/effects/fs.js';
import { canonicalizeAgentPath } from '../agent/path-resolve.js';
import { MIME_BY_EXT } from '../agent/tools/util.js';
import type { ImageAsk } from './generation-params.js';

export interface InputFile { path: string; mimeType: string; sizeBytes: number }

type Read<T> = { ok: true } & T | { ok: false; error: string };

const MOST_GOOGLE_TAKES = 2 * 1024 ** 3;
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'];

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** One named file: present, a picture or a video, and small enough to send. */
function inputFile(raw: unknown): Read<{ file: InputFile }> {
  const named = String(raw);
  const at = canonicalizeAgentPath(named);
  if (!effectFs.existsSync(at)) return { ok: false, error: `No file at ${named}.` };
  const name = path.basename(at);
  const mimeType = MIME_BY_EXT[path.extname(at).toLowerCase()] ?? 'application/octet-stream';
  if (mimeType.startsWith('audio/')) {
    return { ok: false, error: `${name} is a sound file, and the image model does not take sound. For the words in it, use transcribe_audio.` };
  }
  if (!mimeType.startsWith('image/') && !mimeType.startsWith('video/')) {
    return { ok: false, error: `${name} is not a picture or video. The image model takes PNG, JPEG, WEBP, HEIC and HEIF pictures and MP4, MOV, MPEG, WEBM, WMV, 3GP and FLV videos. Convert it first (for a picture, sips can) and pass the new file.` };
  }
  const sizeBytes = effectFs.statSync(at).size;
  if (sizeBytes > MOST_GOOGLE_TAKES) return { ok: false, error: `${name} is larger than 2 GB, the most Google takes for one file.` };
  return { ok: true, file: { path: at, mimeType, sizeBytes } };
}

export function resolveImageInputs(args: Record<string, unknown>): Read<Pick<ImageAsk, 'pictures' | 'videos' | 'mask' | 'youtube'>> {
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
  return {
    ok: true,
    pictures: files.filter((f) => f.mimeType.startsWith('image/')),
    videos: files.filter((f) => f.mimeType.startsWith('video/')),
    mask,
    youtube,
  };
}

export function readImageAsk(args: Record<string, unknown>): Read<{ ask: ImageAsk }> {
  const inputs = resolveImageInputs(args);
  if (!inputs.ok) return inputs;
  const { pictures, videos, mask, youtube } = inputs;
  const workingFrom = pictures.length + videos.length > 0 || youtube !== null;
  const task = text(args.task) ?? 'make';
  return { ok: true, ask: {
    format: text(args.format) ?? 'png',
    transparent: args.transparent === true,
    // A mask edit keeps the picture's own size.
    size: mask ? null : text(args.size),
    // Square only when drawing from words alone; with inputs the result keeps their shape unless one is asked,
    // and work on given pictures (a mask edit, upscale, layers, cut_out, map) always keeps it.
    aspectRatio: mask || task !== 'make' ? null : text(args.aspect_ratio) ?? (workingFrom ? null : '1:1'),
    task,
    webSearch: args.web_search === true,
    pictures, videos, mask, youtube,
  } };
}
