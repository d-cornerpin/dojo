// Everything the Dojo says to Google's Gemini API. The key rides only in the `x-goog-api-key` header, never in
// a URL, and every answer is read into plain words with the key taken out.
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import * as effectFs from '../agent/effects/fs.js';
import { imageAbilities, isImageModelId } from './generation-params.js';
import type { InputFile } from './image-inputs.js';
import type { ShapeAnswer, ShapeCall, ShapeFailure } from './image-generation.js';

export const GOOGLE_API_ROOT = 'https://generativelanguage.googleapis.com';

/** The API root behind a provider's base URL: trailing slashes and a version path dropped; empty is Google's host. */
export function geminiRoot(baseUrl: string | null): string {
  return (baseUrl ?? '').trim().replace(/\/+$/, '').replace(/\/v1(beta)?$/, '') || GOOGLE_API_ROOT;
}

const keyHeader = (key: string): Record<string, string> => ({ 'x-goog-api-key': key });

/** The one reader of a Google error answer, in plain words, with the key taken out. */
export async function googleProblem(res: Response, key: string): Promise<string> {
  const body = await res.text().catch(() => '');
  let message = body;
  try { message = (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? body; } catch { /* not JSON */ }
  const text =
    res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(body)
      ? 'Google did not accept the API key saved for this connection. Copy the key again from Google AI Studio into Settings → Providers.'
      : res.status === 403
        ? 'Google refused this key (permission denied). The Gemini API may not be turned on for the key\'s project in Google AI Studio.'
        : res.status === 429 && /limit: 0|free|billing/i.test(body)
          ? 'This Google key is on the free tier, and this model needs a paid key. Turn on billing for the key\'s project in Google AI Studio, then try again.'
          : res.status === 429
            ? 'Google says too many requests right now. Try again in a minute.'
            : `Google answered HTTP ${res.status}: ${message.slice(0, 300)}`;
  return key ? text.split(key).join('[key]') : text;
}

// The model list, a free call: it checks a key and browses the catalog.
const googleModels = (baseUrl: string | null, key: string, pageSize: number) =>
  fetch(`${geminiRoot(baseUrl)}/v1beta/models?pageSize=${pageSize}`, { headers: keyHeader(key), signal: AbortSignal.timeout(15_000) });

/** Null when Google accepts the key; else what it said. */
export async function checkGoogleKey(baseUrl: string | null, key: string): Promise<string | null> {
  const res = await googleModels(baseUrl, key, 1);
  return res.ok ? null : googleProblem(res, key);
}

/** Google's picture models, in the browse shape, priced from the abilities table where it knows them. */
export async function listGoogleImageModels(baseUrl: string | null, key: string) {
  const res = await googleModels(baseUrl, key, 1000);
  if (!res.ok) throw new Error(await googleProblem(res, key));
  type GoogleModel = { name: string; displayName?: string; inputTokenLimit?: number; outputTokenLimit?: number; supportedGenerationMethods?: string[] };
  const { models = [] } = await res.json() as { models?: GoogleModel[] };
  return models
    .map((m) => ({ ...m, id: m.name.replace(/^models\//, '') }))
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && isImageModelId(m.id))
    .map((m) => {
      const price = imageAbilities('gemini', m.id).price;
      return {
        apiModelId: m.id,
        name: m.displayName || m.id,
        contextWindow: m.inputTokenLimit ?? null,
        maxOutputTokens: m.outputTokenLimit ?? null,
        inputCostPerM: price?.inputPerM ?? null,
        outputCostPerM: price?.outputPerM ?? null,
        priceAvailable: price !== undefined,
        // An unpriced row proposes token pricing in the Add modal (Google bills tokens), not megapixels.
        outputModalities: price ? ['image'] : [],
      };
    });
}

// Pictures go inline while their raw total stays under this (base64 adds a third; Google's guidance is 100 MB a
// request); a bigger picture and every video go up through the Files API.
const INLINE_BUDGET_BYTES = 70 * 1024 * 1024;

// Layers, cut-outs and maps are asked in words with the documented settings: one entry each, so a probe corrects one.
const TASK_PROMPTS: Record<string, { words: (d: string) => string; background: 'TRANSPARENT' | null }> = {
  layers: { words: (d) => `Split this picture into separate full-size layers, each its own PNG with a transparent background: first the background with the objects removed and filled in, then one layer for each object in front. ${d}`, background: 'TRANSPARENT' },
  cut_out: { words: (d) => `Cut each of these objects out of the picture as its own PNG on a transparent background: ${d}`, background: 'TRANSPARENT' },
  map: { words: (d) => `Make this map of the picture, at the same size as the picture: ${d}`, background: null },
};

/** The generateContent body: no sampling or safety settings, no file-type field; the thinking level is set only here. */
function geminiBody({ ask, prompt, apiModelId }: ShapeCall, inputs: object[]): object {
  const job = TASK_PROMPTS[ask.task];
  const level = ask.task !== 'upscale' && imageAbilities('gemini', apiModelId).thinking ? ({ low: 'MINIMAL', high: 'HIGH' } as Record<string, string>)[ask.effort] : undefined;
  const background = ask.transparent ? 'TRANSPARENT' : job?.background;
  const imageSize = ask.size ?? (ask.task === 'upscale' ? '2K' : null);
  const task = ask.format === 'svg' ? 'SVG_LAYERING' : ask.task === 'upscale' ? 'UPSCALE' : null;
  return {
    contents: [{ role: 'user', parts: [...inputs, ...(ask.task === 'upscale' ? [] : [{ text: job ? job.words(prompt) : prompt }])] }],
    ...(ask.webSearch ? { tools: [{ googleSearch: {} }] } : {}),
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      ...(level ? { thinkingConfig: { thinkingLevel: level } } : {}),
      imageConfig: {
        ...(ask.aspectRatio ? { aspectRatio: ask.aspectRatio } : {}),
        ...(imageSize ? { imageSize } : {}),
        ...(background ? { background } : {}),
        ...(task ? { task } : {}),
      },
    },
  };
}

const inline = (f: InputFile) => ({ mimeType: f.mimeType, data: effectFs.readFileSync(f.path).toString('base64') });

/** A mask edit: the one picture marked as the base, then its mask. */
function maskParts(base: InputFile, mask: InputFile): object[] {
  return [
    { inlineData: inline(base), imageMetadata: { referenceType: 'BASE_IMAGE' } },
    { inlineData: inline(mask), imageMetadata: { referenceType: 'MASK' } },
  ];
}

async function inputParts(c: ShapeCall): Promise<object[]> {
  const { ask } = c;
  if (ask.mask) return maskParts(ask.pictures[0], ask.mask);
  const parts: object[] = [];
  let inlined = 0;
  for (const f of [...ask.pictures, ...ask.videos]) {
    const small = f.mimeType.startsWith('image/') && inlined + f.sizeBytes <= INLINE_BUDGET_BYTES;
    if (small) inlined += f.sizeBytes;
    parts.push(small ? { inlineData: inline(f) } : { fileData: { mimeType: f.mimeType, fileUri: await uploadToGoogle(f, c) } });
  }
  if (ask.youtube) parts.push({ fileData: { fileUri: ask.youtube } });
  return parts;
}

type GoogleFile = { name: string; uri: string; state: string };

/** A resumable upload streamed from disk, then a wait until Google has read it. Only the file's name goes with it. */
async function uploadToGoogle(file: InputFile, c: ShapeCall): Promise<string> {
  const root = geminiRoot(c.baseUrl);
  const name = path.basename(file.path);
  const refused = async (res: Response) => new Error(await googleProblem(res, c.key));
  const start = await fetch(`${root}/upload/v1beta/files`, {
    method: 'POST', signal: c.signal, body: JSON.stringify({ file: { display_name: name } }),
    headers: { ...keyHeader(c.key), 'Content-Type': 'application/json', 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(file.sizeBytes), 'X-Goog-Upload-Header-Content-Type': file.mimeType },
  });
  const uploadAt = start.headers.get('x-goog-upload-url');
  if (!start.ok || !uploadAt) throw await refused(start);
  const sent = await fetch(uploadAt, {
    method: 'POST', signal: c.signal, body: await effectFs.openAsBlob(file.path),
    headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
  });
  if (!sent.ok) throw await refused(sent);
  let { file: at } = await sent.json() as { file: GoogleFile };
  while (at.state === 'PROCESSING') {
    await wait(2000, undefined, { signal: c.signal });
    const res = await fetch(`${root}/v1beta/${at.name}`, { headers: keyHeader(c.key), signal: c.signal });
    if (!res.ok) throw await refused(res);
    at = await res.json() as GoogleFile;
  }
  if (at.state !== 'ACTIVE') throw new Error(`Google could not read ${name} (it said ${at.state}).`);
  return at.uri;
}

type GeminiAnswer = {
  candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string } }> } }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; candidatesTokensDetails?: Array<{ modality?: string; tokenCount?: number }> };
};

/** Every non-thought part carrying a file (tool parts carry none) in order, its words, token counts, and why none came. */
function readGeminiAnswer(a: GeminiAnswer): ShapeAnswer {
  const said = (a.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought);
  const parts = said.flatMap((p) => p.inlineData?.data
    ? [{ mimeType: p.inlineData.mimeType ?? '', bytes: Buffer.from(p.inlineData.data, 'base64') }] : []);
  const finish = a.candidates?.[0]?.finishReason;
  const u = a.usageMetadata;
  // Picture tokens are listed by modality; the rest of the answer, and all thinking, is text (none listed: all text).
  const pictureTokens = u?.candidatesTokensDetails?.find((d) => d.modality === 'IMAGE')?.tokenCount ?? 0;
  const outputTokens = (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
  return {
    parts,
    words: said.map((p) => p.text ?? '').join(''),
    usage: { inputTokens: u?.promptTokenCount ?? 0, outputTokens, textOutputTokens: outputTokens - pictureTokens },
    declined: parts.length ? null : a.promptFeedback?.blockReason ?? (finish && finish !== 'STOP' ? finish : null),
  };
}

/** One picture call on Google's own API, single turn. */
export async function dialGemini(c: ShapeCall): Promise<ShapeAnswer | ShapeFailure> {
  const res = await fetch(`${geminiRoot(c.baseUrl)}/v1beta/models/${c.apiModelId}:generateContent`, {
    method: 'POST', signal: c.signal, headers: { 'Content-Type': 'application/json', ...keyHeader(c.key) },
    body: JSON.stringify(geminiBody(c, await inputParts(c))),
  });
  if (!res.ok) return { failure: await googleProblem(res, c.key) };
  return readGeminiAnswer(await res.json() as GeminiAnswer);
}
