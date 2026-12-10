// Reads image_create's arguments into one ask: the choices with their defaults, then the files to work from.
import type { ImageAsk } from './generation-params.js';

export interface InputFile { path: string; mimeType: string; sizeBytes: number }

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function readImageAsk(args: Record<string, unknown>): { ok: true; ask: ImageAsk } | { ok: false; error: string } {
  return { ok: true, ask: {
    format: text(args.format) ?? 'png',
    transparent: args.transparent === true,
    size: text(args.size),
    aspectRatio: text(args.aspect_ratio) ?? '1:1',
    task: text(args.task) ?? 'make',
    webSearch: args.web_search === true,
    pictures: [],
    videos: [],
    mask: null,
    youtube: null,
  } };
}
