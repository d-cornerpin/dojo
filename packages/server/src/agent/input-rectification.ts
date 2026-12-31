// Input rectification: engine-side fixers for known bad inputs. Each rectifier inspects one
// input before the model sees it, and its agentNote arrives as `[System: ...]`.

import type { PreparedImage } from './image-prep.js';
import { prepareImageForModel, formatBytes } from './image-prep.js';
import type { UploadedFile } from '../gateway/upload-store.js';

/** The shape of an uploaded file, answered in one place: the upload store owns it. */
export type AttachmentInput = UploadedFile;

/** The rectified bytes that replace the original. */
export interface RectificationResult {
  mediaType: PreparedImage['mediaType'];
  data: Buffer;
  agentNote?: string;
  /** True iff this rectification ran fresh THIS turn; it drives the one-shot user note. */
  freshlyApplied: boolean;
}

export type Rectifier = (att: AttachmentInput) => Promise<RectificationResult | null>;


// A picture that cannot be prepared is dropped, and the turn gets the "could not be processed" note.
async function imageDownscaleRectifier(att: AttachmentInput): Promise<RectificationResult | null> {
  if (att.category !== 'image') return null;
  const prepared: PreparedImage | null = await prepareImageForModel(att.path, att.mimeType);
  if (!prepared) return null;
  return {
    mediaType: prepared.mediaType,
    data: prepared.data,
    freshlyApplied: prepared.freshlyResized,
    agentNote: prepared.freshlyResized
      ? `Image \`${att.filename}\` was downscaled from ${formatBytes(prepared.originalSize)} to ${formatBytes(prepared.finalSize)} to fit the model's picture limits.`
      : undefined,
  };
}

// Registry: tried in order, first non-null wins; more-specific rectifiers go earlier.
const RECTIFIERS: Rectifier[] = [
  imageDownscaleRectifier,
];

export async function rectifyAttachment(att: AttachmentInput): Promise<RectificationResult | null> {
  for (const fn of RECTIFIERS) {
    const result = await fn(att);
    if (result) return result;
  }
  return null;
}
