// Image generation backend, called only by the `image_create` tool (`agent/tools/cat/media.ts`).
// One door, two provider shapes: Google's own API (`image-gemini.ts`) for a connection declared as gemini-api, and
// OpenAI-compatible `/v1/chat/completions` with `modalities: ['image']` (what OpenRouter serves) for every other.
// Every returned part that truly is a picture or an SVG is saved under its own type in ~/.dojo/uploads/generated/.

import * as effectFs from '../agent/effects/fs.js';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../logger.js';
import { getProviderCredential } from '../config/loader.js';
import { imagePixelDimensions } from '../memory/budget.js';
import { openAgentCall, STOPPED_BY_USER, type AgentCallSlot } from '../agent/abortable-call.js';
import { MIME_BY_EXT } from '../agent/tools/util.js';
import { homeDir } from '../home.js';
import { openAiCompatibleUrl } from './openai-compatible-url.js';
import { imageAbilities, imageModelRow, imageShapeOf, type ImageAsk } from './image-abilities.js';
import { dialGemini } from './image-gemini.js';
import { checkedPath } from './image-inputs.js';

const logger = createLogger('image-gen');

export const GENERATED_IMAGES_DIR = path.join(homeDir(), '.dojo', 'uploads', 'generated');

export function ensureGeneratedImagesDir(): void {
  if (!effectFs.existsSync(GENERATED_IMAGES_DIR)) {
    effectFs.mkdirSync(GENERATED_IMAGES_DIR, { recursive: true });
    logger.info('Created generated-images directory', { path: GENERATED_IMAGES_DIR });
  }
}

export interface GenerateImageRequest {
  modelId: string;     // dojo models.id (not api_model_id)
  prompt: string;      // full prompt text to send the model
  ask?: ImageAsk;      // what to make and from what; absent is a plain picture from the prompt alone
  // Whose stop cuts this call. Required: an optional agent id would be an un-abortable dial.
  agentId: string;
}

export interface GeneratedFile { filePath: string; mimeType: string; sizeBytes: number }

export interface GenerateImageSuccess {
  ok: true;
  files: GeneratedFile[];  // in the order the provider sent them
  usage: Usage;
  megapixels: number;      // over every raster file; megapixel-priced models are charged by it
  notes: string[];         // what the agent should know about the result
}

export interface GenerateImageError {
  ok: false;
  error: string;
  // `STOPPED` is the user's own button, not a provider failure; every other code is something that went wrong.
  code: 'MODEL_NOT_FOUND' | 'NO_CREDENTIAL' | 'CAPABILITY_MISSING' | 'HTTP_ERROR' | 'NO_IMAGE_RETURNED' | 'DECODE_ERROR' | 'WRITE_ERROR' | 'TIMEOUT' | 'STOPPED' | 'UNKNOWN';
  usage?: Usage;           // the provider answered and spent tokens, but nothing could be saved
}

export type GenerateImageResult = GenerateImageSuccess | GenerateImageError;

/** Token counts the provider reported for one call. */
export interface Usage { inputTokens: number; outputTokens: number; textOutputTokens?: number; textOutputPerM?: number }
/** One picture call on one provider shape, under the one stop-and-deadline signal. */
export interface ShapeCall { baseUrl: string | null; apiModelId: string; key: string; prompt: string; ask: ImageAsk; signal: AbortSignal }
/** What a shape sent back: every part under its own label, its words, its usage, and its reason when it made nothing. */
export interface ShapeAnswer { parts: Array<{ mimeType: string; bytes: Buffer }>; words: string; usage: Usage; declined: string | null }
export interface ShapeFailure { failure: string }

const PLAIN_ASK: ImageAsk = {
  format: null, effort: 'normal', transparent: false, size: null, aspectRatio: null, task: 'make', webSearch: false, pictures: [], videos: [], mask: null, youtube: null,
};

// Parse "W:H" (e.g. "16:9") into a width/height ratio; null when unreadable, so callers skip the check
// rather than raise a false mismatch.
function parseAspectRatio(s: string): number | null {
  const m = s.match(/^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/);
  const ratio = m ? parseFloat(m[1]) / parseFloat(m[2]) : NaN;
  return ratio > 0 && Number.isFinite(ratio) ? ratio : null;
}

function capabilitiesInclude(capsJson: string | null, capability: string): boolean {
  try { return (JSON.parse(capsJson ?? '[]') as unknown[]).includes(capability); } catch { return false; }
}

// A raster picture is known by its format's signature; a link or other text decoded as base64 has none.
function signatureOf(b: Buffer): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** The true type of a returned part: a raster picture by its bytes, an SVG by its label and its shape; else null. */
function typeOf(part: { mimeType: string; bytes: Buffer }): string | null {
  if (part.mimeType !== 'image/svg+xml') return signatureOf(part.bytes);
  const text = part.bytes.toString('utf8').replace(/^\uFEFF?\s*/, '');
  return /^<(svg|\?xml)/.test(text) && text.includes('</svg>') ? 'image/svg+xml' : null;
}

// Image models routinely take several minutes (OpenRouter under load). Generation runs as a background job and
// image is one blocking call (no poller), so this ceiling is the whole budget.
const IMAGE_GEN_TIMEOUT_MS = 600_000;

// `AbortSignal.timeout` throws 'TimeoutError' and a manual abort 'AbortError'; either (or their stringified
// forms) means the deadline was hit, not a decode or transport error.
function isTimeoutError(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null;
  return !!e && (e.name === 'TimeoutError' || e.name === 'AbortError' || /aborted|timed?\s*out|timeout/i.test(String(e.message)));
}

/**
 * The stop door: opens the call slot before the model row is read, so a stop that already landed is answered
 * by `refused` instead of a dial. The slot is released in a `finally` that no early return can skip.
 */
export async function generateImage(req: GenerateImageRequest): Promise<GenerateImageResult> {
  // `background`: the delivery outlives its turn (it waits for the agent to go idle before dialling), so the
  // turn ending must not kill it. Only the owner's own stop reaches this call.
  const slot = openAgentCall(req.agentId, 'background');
  try {
    if (slot.refused) {
      logger.info('Image generation refused: the user stopped this agent', { modelId: req.modelId });
      return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    }
    return await dialImage(req, slot);
  } finally {
    slot.release();
  }
}

async function dialImage(req: GenerateImageRequest, slot: AgentCallSlot): Promise<GenerateImageResult> {
  ensureGeneratedImagesDir();

  const row = imageModelRow(req.modelId);
  if (!row) {
    return { ok: false, error: `Model not found: ${req.modelId}`, code: 'MODEL_NOT_FOUND' };
  }

  if (!capabilitiesInclude(row.capabilities, 'image_generation')) {
    return {
      ok: false,
      error: `Model ${row.apiModelId} does not have image_generation capability. ` +
             `Pick a different model in Settings → Models → Image Generation Model, or refresh capabilities on this row.`,
      code: 'CAPABILITY_MISSING',
    };
  }

  const credential = getProviderCredential(row.providerId);
  if (!credential) {
    return {
      ok: false,
      error: `No API credential configured for provider ${row.providerId}`,
      code: 'NO_CREDENTIAL',
    };
  }

  const ask = req.ask ?? PLAIN_ASK;
  const svgCut = ask.format === 'svg' && (ask.size === '4K' || ask.size === '8K');   // SVG is made at 2K at most
  const shape = imageShapeOf({ type: row.providerType, behavesLike: row.behavesLike });
  const call: ShapeCall = {
    baseUrl: row.baseUrl, apiModelId: row.apiModelId, key: credential, prompt: req.prompt,
    ask: svgCut ? { ...ask, size: '2K' } : ask,
    // The stop and the 10-minute ceiling on one signal, over every upload, wait and body read of the call.
    signal: AbortSignal.any([slot.signal, AbortSignal.timeout(IMAGE_GEN_TIMEOUT_MS)]),
  };
  logger.info('Generating image', {
    modelId: req.modelId, apiModelId: row.apiModelId, shape, task: ask.task, format: ask.format,
    inputs: ask.pictures.length + ask.videos.length, aspectRatio: ask.aspectRatio ?? '(unset)',
  });

  let answer: ShapeAnswer | ShapeFailure;
  try {
    answer = shape === 'gemini' ? await dialGemini(call) : await dialChatCompletions(call);
  } catch (err) {
    // `isTimeoutError` reads a bare `AbortError` as the deadline, so the stop is checked FIRST or the user's
    // button would read as a timeout.
    if (slot.cutByStop()) return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    if (isTimeoutError(err)) {
      return {
        ok: false,
        error: `Image generation timed out after ${Math.round(IMAGE_GEN_TIMEOUT_MS / 60000)} minutes. The provider or model is slow or overloaded right now. Try again in a moment, switch the image model, or simplify the prompt.`,
        code: 'TIMEOUT',
      };
    }
    return { ok: false, error: `Image generation request failed: ${err instanceof Error ? err.message : String(err)}`, code: 'HTTP_ERROR' };
  }
  if ('failure' in answer) return { ok: false, error: answer.failure, code: 'HTTP_ERROR' };
  // Google bills a picture model's words and thinking at its text rate, which the table knows per model family.
  answer.usage.textOutputPerM = shape === 'gemini' ? imageAbilities('gemini', row.apiModelId).price?.textOutputPerM : undefined;

  const result = saveOutputs(answer, ask, svgCut ? ['SVG is made at 2K at most, so it was made at 2K.'] : []);
  logger.info('Image generation answered', {
    modelId: req.modelId, ok: result.ok, files: result.ok ? result.files.length : 0, ...answer.usage,
  });
  return result;
}

/** The OpenAI-compatible chat call: the prompt and any input pictures in one user message; shape and size in image_config. */
async function dialChatCompletions(c: ShapeCall): Promise<ShapeAnswer | ShapeFailure> {
  const { ask } = c;
  // The ratio goes on both channels, since none is universal: the body field (Gemini-class models honor it) and
  // prose. Flux-class models honor neither, which is why the result's shape is measured.
  const text = ask.aspectRatio ? `${c.prompt}\n\nAspect ratio: ${ask.aspectRatio}` : c.prompt;
  const pictures = ask.pictures.map((p) => ({
    type: 'image_url', image_url: { url: `data:${p.mimeType};base64,${effectFs.readFileSync(checkedPath(p)).toString('base64')}` },
  }));
  const imageConfig = { ...(ask.aspectRatio ? { aspect_ratio: ask.aspectRatio } : {}), ...(ask.size ? { image_size: ask.size } : {}) };
  const res = await fetch(openAiCompatibleUrl(c.baseUrl, 'chat/completions'), {
    method: 'POST',
    signal: c.signal,
    // OpenRouter attribution header; other providers ignore it.
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${c.key}`, 'X-Title': 'Dojo Agent Platform - Image Generation' },
    // `modalities: ['image']`, not ['image', 'text']: pure image models (FLUX) return 404 if text is requested.
    body: JSON.stringify({
      model: c.apiModelId,
      messages: [{ role: 'user', content: pictures.length ? [{ type: 'text', text }, ...pictures] : text }],
      modalities: ['image'],
      ...(Object.keys(imageConfig).length ? { image_config: imageConfig } : {}),
    }),
  });
  if (!res.ok) return { failure: `Image provider returned HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}` };
  const data = await res.json() as {
    choices?: Array<{ message?: { content?: string | null; images?: Array<{ image_url?: { url?: string } }> } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const message = data.choices?.[0]?.message;
  return {
    parts: (message?.images ?? []).map((i) => partOfUrl(i.image_url?.url ?? '')),
    words: message?.content ?? '',
    usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
    declined: null,
  };
}

/** A data URL or bare base64 as its bytes; a web link stays a link, so it is never saved as a picture. */
function partOfUrl(url: string): { mimeType: string; bytes: Buffer } {
  const data = url.match(/^data:([^;]+);base64,(.+)$/);
  if (data) return { mimeType: data[1], bytes: Buffer.from(data[2], 'base64') };
  return /^[a-z]+:/i.test(url) ? { mimeType: 'text/uri-list', bytes: Buffer.from(url) } : { mimeType: 'image/png', bytes: Buffer.from(url, 'base64') };
}

/** Saves every part that truly is a picture or an SVG, under its own type, and says what was not saved and why. */
function saveOutputs(answer: ShapeAnswer, ask: ImageAsk, notes: string[]): GenerateImageResult {
  const { usage, parts, words } = answer;
  const id = uuidv4();
  const files: GeneratedFile[] = [];
  let megapixels = 0;
  let first: { width: number; height: number } | null = null;
  for (const [n, part] of parts.entries()) {
    const mimeType = typeOf(part);
    if (!mimeType) { notes.push(`One returned part (${part.mimeType}) was not a usable file and was not saved.`); continue; }
    const filePath = path.join(GENERATED_IMAGES_DIR, `${id}-${n + 1}${Object.keys(MIME_BY_EXT).find((e) => MIME_BY_EXT[e] === mimeType)}`);
    try {
      effectFs.writeFileSync(filePath, part.bytes);
    } catch (err) {
      return { ok: false, error: `Failed to write image to disk: ${err instanceof Error ? err.message : String(err)}`, code: 'WRITE_ERROR', usage };
    }
    files.push({ filePath, mimeType, sizeBytes: part.bytes.length });
    if (mimeType === 'image/svg+xml' && /@import|url\(\s*['"]?https?:/i.test(part.bytes.toString('utf8'))) notes.push(
      'The SVG refers to web fonts or files online: its text looks as designed only where those can load; the Dojo shows it as an image, which loads nothing from outside.');
    const size = mimeType === 'image/svg+xml' ? null : imagePixelDimensions(part.bytes);
    if (size && size.height > 0) { megapixels += (size.width * size.height) / 1_000_000; first ??= size; }
  }

  if (files.length === 0) {
    if (answer.declined) {
      return { ok: false, error: `Google made no picture (its reason: ${answer.declined}).${words ? ` Its words: ${words.slice(0, 300)}` : ''}`, code: 'NO_IMAGE_RETURNED', usage };
    }
    const what = parts.length === 0 ? (words ? `words only: ${words.slice(0, 120)}` : 'nothing')
      : parts[0].mimeType === 'text/uri-list' ? 'a link' : `a part labelled ${parts[0].mimeType}`;
    return {
      ok: false,
      error: `The image provider sent back nothing the Dojo could save as a picture or SVG file (it sent ${what}), so nothing was saved. Try again, or pick a different image model.`,
      code: parts.length ? 'DECODE_ERROR' : 'NO_IMAGE_RETURNED',
      usage,
    };
  }

  if (ask.format === 'svg' && !files.some((f) => f.mimeType === 'image/svg+xml')) {
    notes.push('You asked for an SVG, but only the PNG preview came back, so no SVG file was made.');
  }
  if (words.trim()) notes.push(`The model said: ${words.trim().slice(0, 500)}`);
  if (ask.task === 'layers') notes.push('The first file is the background with the objects removed and filled in; each next one is one object on a see-through canvas, in its place.');
  if (ask.task === 'cut_out') notes.push('Each cut-out is centred and enlarged on its own see-through canvas, in the order named, so it does not line up with the original picture.');
  // No provider field picks the picture type, and the Dojo converts none: the agent is told what came.
  const other = files.find((f) => (ask.format === 'png' || ask.format === 'jpeg') && f.mimeType !== `image/${ask.format}`);
  if (other) notes.push(`You asked for ${ask.format}, and the model sent ${other.mimeType}: it picks the type itself (on Google an opaque picture is always JPEG; transparent: true gives a PNG). The Dojo does not convert pictures; sips can.`);
  // When the first picture's shape is more than 5% off the ratio that was sent, the agent is told (provider
  // rounding stays inside 5%; the standard ratios are much further apart).
  const asked = ask.aspectRatio ? parseAspectRatio(ask.aspectRatio) : null;
  if (asked && first && Math.abs(first.width / first.height - asked) / asked > 0.05) {
    notes.push(
      `Requested aspect ratio ${ask.aspectRatio} was not honored: the provider returned ` +
      `${first.width}x${first.height}. This image model sizes to its own native ` +
      `output and ignores ratio hints. Tell the person you are talking to, or retry with a model that accepts a size parameter.`,
    );
  }
  return { ok: true, files, usage, megapixels, notes };
}
