// Per-model generation parameter specs, in two layers: (1) agent to tool: the agent supplies a fixed canonical set
// (video: duration / aspect_ratio / resolution) and `validateCanonicalParams()` kicks the call back when one is
// missing or outside the model's allowed set; (2) tool to model: `buildWireBody()` translates the validated values
// into the provider's body fields. Specs are seeded from the family registry on add and on boot backfill, stored in
// models.generation_params and user-editable; a stored spec is never overwritten (it may hold user edits).
// Image abilities are a code table instead: they depend on the connection as well as the model, and probes correct them.

import type { GenerationParamSpec, GenerationParamField } from '@dojo/shared';
import { settingsPath } from '@dojo/shared';
import { speaksGeminiApi } from '../agent/model-contract.js';
import type { InputFile } from './image-inputs.js';
import { getDb } from '../db/connection.js';
import * as effectFs from '../agent/effects/fs.js';
import { imagePixelDimensions } from '../memory/budget.js';
import { createLogger } from '../logger.js';

const logger = createLogger('generation-params');

// Canonical params the agent must supply, per generation kind. Video first.
export const VIDEO_CANONICAL_PARAMS = ['duration', 'aspect_ratio', 'resolution'] as const;

// ── Family registry: seed specs keyed by api_model_id family ──

function videoSpec(opts: {
  durationValues?: number[];
  durationMin?: number;
  durationMax?: number;
  durationDefault: number;
  aspects: string[];
  aspectDefault: string;
  resolutions: string[];
  resolutionDefault: string;
}): GenerationParamSpec {
  return {
    duration: {
      accepted: true,
      values: opts.durationValues ?? [],
      min: opts.durationMin,
      max: opts.durationMax,
      default: opts.durationDefault,
      // OpenRouter's /v1/videos body takes an integer `duration` (seconds); the OpenAI spelling `seconds` is ignored.
      wireField: 'duration',
      wireType: 'number',
    },
    aspect_ratio: {
      accepted: true,
      values: opts.aspects,
      default: opts.aspectDefault,
      wireField: 'size',
      wireType: 'string',
    },
    resolution: {
      accepted: true,
      values: opts.resolutions,
      default: opts.resolutionDefault,
      wireField: 'size',
      wireType: 'string',
    },
  };
}

// Starting points, editable on the model card: OpenRouter's catalog does not expose video param schemas, so the
// accepted ranges are confirmed by the user. Providers silently clamp a duration outside the discrete set a model
// accepts (values from OpenRouter's GET /api/v1/videos/models capability report).
const GENERIC_VIDEO = videoSpec({
  durationValues: [4, 5, 6, 8, 10, 12], durationDefault: 5,
  aspects: ['16:9', '9:16', '1:1'], aspectDefault: '16:9',
  resolutions: ['720p', '1080p'], resolutionDefault: '720p',
});
const SEEDANCE_VIDEO = videoSpec({
  durationValues: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], durationDefault: 5,
  aspects: ['16:9', '9:16', '1:1'], aspectDefault: '16:9',
  resolutions: ['480p', '720p', '1080p'], resolutionDefault: '720p',
});
const VEO_VIDEO = videoSpec({
  durationValues: [4, 6, 8], durationDefault: 8,
  aspects: ['16:9', '9:16'], aspectDefault: '16:9',
  resolutions: ['720p', '1080p'], resolutionDefault: '720p',
});

export function defaultVideoSpecFor(apiModelId: string): GenerationParamSpec {
  const id = apiModelId.toLowerCase();
  if (id.includes('seedance')) return structuredClone(SEEDANCE_VIDEO);
  if (id.includes('veo')) return structuredClone(VEO_VIDEO);
  return structuredClone(GENERIC_VIDEO);
}

// ── Image abilities: what a picture model can do on its connection ──

export type ImageShape = 'gemini' | 'chat-completions';
export type ImageTask = 'make' | 'upscale' | 'layers' | 'cut_out' | 'map';

export interface ImageAbilities {
  formats: Array<'png' | 'jpeg' | 'svg'>;
  transparent: boolean;
  sizes: string[];            // [] = the model's own size only
  pictures: number;           // input pictures; 0 = none
  pictureTypes: string[];     // MIME types taken as input pictures
  videos: number;             // input video files; 0 = none
  youtube: boolean;
  mask: boolean;
  search: boolean;
  thinking: boolean;          // takes a thinking level (effort low or high)
  tasks: ImageTask[];         // [] = the model cannot be used on this connection at all
  price?: { inputPerM: number; outputPerM: number; textOutputPerM?: number };   // outputPerM is the picture rate
}

const GEMINI_PICTURES = ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif'];
const OPENAI_PICTURES = ['image/png', 'image/jpeg', 'image/webp'];

// First match on the id wins; a row is keyed by a model family, never one exact id.
const IMAGE_ROWS: Array<{ shape: ImageShape; family: RegExp; can: ImageAbilities }> = [
  { shape: 'gemini', family: /nano-banana-3/, can: {
    formats: ['png', 'jpeg', 'svg'], transparent: true, sizes: ['1K', '2K', '4K', '8K', 'WIDTHxHEIGHT'], pictures: 14,
    pictureTypes: GEMINI_PICTURES, videos: 10, youtube: true, mask: true, search: true, thinking: true,
    tasks: ['make', 'upscale', 'layers', 'cut_out', 'map'], price: { inputPerM: 1.5, outputPerM: 30, textOutputPerM: 7.5 } } },
  { shape: 'chat-completions', family: /nano-banana-3/, can: {
    formats: ['png'], transparent: false, sizes: ['1K', '2K', '4K'], pictures: 14, pictureTypes: OPENAI_PICTURES,
    videos: 0, youtube: false, mask: false, search: false, thinking: false, tasks: ['make'] } },
];

// A careful default for a model with no row: every Gemini picture model takes at least 3 input pictures.
const DEFAULT_ABILITIES: Record<ImageShape, ImageAbilities> = {
  'gemini': { formats: ['png'], transparent: false, sizes: [], pictures: 3, pictureTypes: GEMINI_PICTURES,
    videos: 0, youtube: false, mask: false, search: false, thinking: false, tasks: ['make'] },
  'chat-completions': { formats: ['png'], transparent: false, sizes: [], pictures: 0, pictureTypes: OPENAI_PICTURES,
    videos: 0, youtube: false, mask: false, search: false, thinking: false, tasks: ['make'] },
};

/** The model id without its catalog prefix (`google/`, `models/`). */
const bareImageId = (apiModelId: string): string => apiModelId.replace(/^(models|google)\//, '').toLowerCase();

function imageRow(shape: ImageShape, apiModelId: string): ImageAbilities | null {
  const id = bareImageId(apiModelId);
  return IMAGE_ROWS.find((r) => r.shape === shape && r.family.test(id))?.can ?? null;
}

export function imageAbilities(shape: ImageShape, apiModelId: string): ImageAbilities {
  return imageRow(shape, apiModelId) ?? DEFAULT_ABILITIES[shape];
}

export function isImageModelId(apiModelId: string): boolean {
  return /image|banana/i.test(bareImageId(apiModelId));
}

export const PIXEL_SIZE = /^(\d+)x(\d+)$/;   // a size in pixels; the abilities table lists it as the size 'WIDTHxHEIGHT'

/** One image_create ask, read from the tool's arguments; `imageAskProblem` checks its values. */
export interface ImageAsk {
  format: string | null;      // null: a picture of whatever type the model sends
  effort: string;             // low, normal (the model's own thinking) or high
  transparent: boolean;
  size: string | null;
  aspectRatio: string | null;
  task: string;
  webSearch: boolean;
  pictures: InputFile[];
  videos: InputFile[];
  mask: InputFile | null;
  youtube: string | null;
}

export interface ImageModelFacts { name: string; apiModelId: string; providerType: string; behavesLike: string | null }
export interface ImageModelRow extends ImageModelFacts { capabilities: string | null; providerId: string; baseUrl: string | null }

/** The one reader of a picture model's row and its provider's connection. */
export function imageModelRow(modelId: string): ImageModelRow | undefined {
  return getDb().prepare(`SELECT m.name, m.api_model_id AS apiModelId, m.capabilities, p.id AS providerId, p.type AS providerType,
    p.base_url AS baseUrl, p.behaves_like AS behavesLike FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.id = ?`)
    .get(modelId) as ImageModelRow | undefined;
}

export function imageShapeOf(p: { type: string; behavesLike: string | null }): ImageShape {
  return speaksGeminiApi(p) ? 'gemini' : 'chat-completions';
}

const listWords = (items: string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** An ask whose parts contradict each other, whatever the model. */
function askShapeProblem(a: ImageAsk): string | null {
  const onPictures = a.task !== 'make';
  const pixels = PIXEL_SIZE.exec(a.size ?? '');
  if (!['make', 'upscale', 'layers', 'cut_out', 'map'].includes(a.task)) return 'task must be one of make, upscale, layers, cut_out, map.';
  if (a.format !== null && !['png', 'jpeg', 'svg'].includes(a.format)) return 'format must be png, jpeg or svg.';
  if (!['low', 'normal', 'high'].includes(a.effort)) return 'effort must be low, normal or high.';
  if (a.size !== null && !pixels && !['1K', '2K', '4K', '8K'].includes(a.size)) return 'size must be 1K, 2K, 4K, 8K or a WIDTHxHEIGHT in pixels such as 1200x800.';
  if (pixels && (a.aspectRatio || [pixels[1], pixels[2]].some((n) => +n < 512 || +n > 2048))) return 'A size in pixels takes 512 to 2048 on each side, such as 1200x800, and sets the shape itself: leave aspect_ratio out.';
  if (a.transparent && a.format === 'jpeg') return 'A see-through background needs png or svg, not jpeg.';
  if (a.format === 'svg' && (a.mask || onPictures)) return 'SVG cannot be combined with a mask, an upscale, layers, cut_out or map.';
  if (onPictures && a.task !== 'upscale' && a.format !== null) return 'layers and cut_out make see-through PNG files and map makes a JPEG picture: leave format out.';
  if (a.mask && (onPictures || a.pictures.length !== 1 || a.videos.length > 0 || a.youtube)) {
    return 'A mask edit is task make with exactly one picture in inputs, no video and no youtube_link.';
  }
  if (onPictures && a.pictures.length === 0) return 'upscale, layers, cut_out and map work on a picture: pass at least one picture in inputs.';
  if (onPictures && (a.videos.length > 0 || a.youtube)) return 'upscale, layers, cut_out and map work on pictures only: no video and no youtube_link.';
  if (a.task === 'upscale' && a.size !== null && !['2K', '4K', '8K'].includes(a.size)) return 'upscale makes 2K, 4K or 8K; leave size out for 2K.';
  // Google refuses 8K from a 1K picture and makes it from a 2K one (about 4 megapixels).
  const px = a.task === 'upscale' && a.size === '8K' ? a.pictures.map((p) => imagePixelDimensions(effectFs.readFileSync(p.path))).find((d) => d && d.width * d.height < 4_000_000) : null;
  if (px) return `An 8K upscale needs a picture of at least 2K (about 4 megapixels, such as 2048x2048), and this one is ${px.width}x${px.height}. Upscale it to 2K first, then upscale that file to 8K.`;
  if (a.webSearch && (a.format === 'svg' || a.mask || a.task === 'upscale')) return 'web_search cannot be combined with SVG, a mask or an upscale.';
  return null;
}

/** What the ask needs that this connection lacks, in plain words. */
function missingAbilities(a: ImageAsk, can: ImageAbilities): string[] {
  const miss: string[] = [];
  if (!(can.tasks as string[]).includes(a.task)) miss.push(a.task === 'make' ? 'making pictures' : `the ${a.task} task`);
  if (a.format && !(can.formats as string[]).includes(a.format)) miss.push(`${a.format.toUpperCase()} files`);
  if (a.transparent && !can.transparent) miss.push('a see-through background');
  if (a.size && !can.sizes.includes(PIXEL_SIZE.test(a.size) ? 'WIDTHxHEIGHT' : a.size)) miss.push(`size ${a.size}`);
  if (a.pictures.length > can.pictures) miss.push(can.pictures === 0 ? 'input pictures' : `more than ${can.pictures} input pictures`);
  const otherTypes = new Set(a.pictures.map((p) => p.mimeType).filter((m) => !can.pictureTypes.includes(m)));
  for (const t of otherTypes) miss.push(`${t.slice('image/'.length).split('+')[0].toUpperCase()} pictures`);
  if (a.videos.length > can.videos) miss.push(can.videos === 0 ? 'video input' : `more than ${can.videos} video files`);
  if (a.youtube && !can.youtube) miss.push('a YouTube link');
  if (a.mask && !can.mask) miss.push('mask edits');
  if (a.webSearch && !can.search) miss.push('web search');
  return miss;
}

function canSentence(can: ImageAbilities): string {
  if (can.tasks.length === 0) return 'nothing (it cannot be used for pictures on this connection at all)';
  return [
    `make ${listWords(can.formats.map((f) => f.toUpperCase()))} files`,
    can.transparent && 'see-through backgrounds',
    can.sizes.length ? `sizes ${listWords(can.sizes)}` : 'its own size only',
    can.pictures && `up to ${can.pictures} input pictures`,
    listWords([can.videos ? 'video files' : '', can.youtube ? 'one YouTube link' : ''].filter(Boolean)),
    can.mask && 'mask edits',
    can.search && 'web search',
    listWords(can.tasks.filter((t) => t !== 'make')),
  ].filter(Boolean).join('; ');
}

/** THE check of an image ask against the model that will run: null to go ahead, or the one text the agent gets. */
export function imageAskProblem(ask: ImageAsk, model: ImageModelFacts, asker: string): string | null {
  const shaped = askShapeProblem(ask);
  if (shaped) return shaped;
  const shape = imageShapeOf({ type: model.providerType, behavesLike: model.behavesLike });
  const can = imageAbilities(shape, model.apiModelId);
  const missing = missingAbilities(ask, can);
  if (missing.length === 0) return null;
  const google = shape === 'chat-completions' ? imageRow('gemini', model.apiModelId) : null;
  const googleLine = google && missingAbilities(ask, google).length === 0
    ? `The same model through a direct Google connection can do all of it (the owner adds one in ${settingsPath('providers')}, type Google (images), with a paid Google AI Studio key). `
    : '';
  return `The image model chosen in Settings (${model.name}) cannot do this on its connection: ${listWords(missing)}. ` +
    `It can: ${canSentence(can)}. ${googleLine}Nothing was started and nothing was charged. ` +
    `Tell ${asker} what it can do, or call image_create again without what it cannot do.`;
}

// ── Validation (agent → tool boundary) ──

export interface CanonicalValidationResult {
  ok: boolean;
  errors: string[]; // human-readable, used to build the kick-back message
  normalized: Record<string, string | number>;
}

function validateValue(
  field: GenerationParamField,
  raw: unknown,
): { ok: true; value: string | number } | { ok: false; message: string } {
  if (field.values.length > 0) {
    const match = field.values.find((v) => String(v) === String(raw));
    if (match === undefined) {
      return { ok: false, message: `must be one of: ${field.values.join(', ')}` };
    }
    return { ok: true, value: match };
  }
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return { ok: false, message: 'must be a number' };
  if (field.min !== undefined && n < field.min) return { ok: false, message: `must be >= ${field.min}` };
  if (field.max !== undefined && n > field.max) return { ok: false, message: `must be <= ${field.max}` };
  return { ok: true, value: n };
}

function presenceHint(field: GenerationParamField | undefined): string {
  if (!field) return '';
  if (field.values.length > 0) return ` (one of: ${field.values.join(', ')})`;
  if (field.min !== undefined || field.max !== undefined) {
    return ` (between ${field.min ?? '?'} and ${field.max ?? '?'})`;
  }
  return '';
}

// The agent must supply every canonical param whether or not the model accepts it on the wire (uniform tool
// contract); values are checked against the model's allowed set when the spec defines the param.
export function validateCanonicalParams(
  spec: GenerationParamSpec | null,
  canonicalNames: readonly string[],
  provided: Record<string, unknown>,
): CanonicalValidationResult {
  const errors: string[] = [];
  const normalized: Record<string, string | number> = {};

  for (const name of canonicalNames) {
    const field = spec?.[name];
    const raw = provided[name];
    const missing = raw === undefined || raw === null || raw === '';
    if (missing) {
      errors.push(`${name} is required${presenceHint(field)}`);
      continue;
    }
    if (field) {
      const res = validateValue(field, raw);
      if (!res.ok) {
        errors.push(`${name} ${res.message}`);
        continue;
      }
      normalized[name] = res.value;
    } else {
      normalized[name] = typeof raw === 'number' ? raw : String(raw);
    }
  }

  return { ok: errors.length === 0, errors, normalized };
}

// ── Wire mapping (tool → model boundary) ──

// Compose a WIDTHxHEIGHT size from aspect ratio + resolution: video providers take one `size` field, but the agent
// thinks in aspect_ratio + resolution.
export function composeSize(aspect: string, resolution: string): string {
  const h = resolution.includes('1080') ? 1080 : resolution.includes('480') ? 480 : 720;
  const long = Math.round((h * 16) / 9);
  switch (aspect) {
    case '9:16':
      return `${h}x${long}`;
    case '1:1':
      return `${h}x${h}`;
    case '16:9':
    default:
      return `${long}x${h}`;
  }
}

// Translate validated canonical values into the provider body: only accepted params are emitted, and params sharing
// wireField `size` are composed from aspect_ratio + resolution.
export function buildWireBody(
  spec: GenerationParamSpec,
  normalized: Record<string, string | number>,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const wireFields = new Set<string>();

  for (const [name, field] of Object.entries(spec)) {
    if (!field.accepted) continue;
    if (!(name in normalized)) continue;
    wireFields.add(field.wireField);
    if (field.wireField === 'size') continue; // handled below as a composite
    body[field.wireField] = field.wireType === 'string' ? String(normalized[name]) : Number(normalized[name]);
  }

  if (wireFields.has('size')) {
    const aspect = typeof normalized['aspect_ratio'] === 'string' ? (normalized['aspect_ratio'] as string) : '16:9';
    const resolution = typeof normalized['resolution'] === 'string' ? (normalized['resolution'] as string) : '720p';
    body.size = composeSize(aspect, resolution);
  }

  return body;
}

// ── DB helpers + seeding ──

export function getModelGenerationParams(modelId: string): GenerationParamSpec | null {
  const db = getDb();
  const row = db.prepare('SELECT generation_params FROM models WHERE id = ?').get(modelId) as
    | { generation_params: string | null }
    | undefined;
  if (!row || !row.generation_params) return null;
  try {
    const spec = JSON.parse(row.generation_params) as unknown;
    // Only the right shape is a list: an object whose every field has a `values` array and a `wireField` name.
    const fields = spec && typeof spec === 'object' && !Array.isArray(spec) ? Object.values(spec as Record<string, unknown>) : null;
    const wellFormed = fields !== null && fields.every((f) => !!f && typeof f === 'object'
      && Array.isArray((f as { values?: unknown }).values) && typeof (f as { wireField?: unknown }).wireField === 'string');
    return wellFormed ? (spec as GenerationParamSpec) : null;
  } catch {
    return null;
  }
}

export function setModelGenerationParams(modelId: string, spec: GenerationParamSpec): void {
  const db = getDb();
  db.prepare("UPDATE models SET generation_params = ?, updated_at = datetime('now') WHERE id = ?").run(
    JSON.stringify(spec),
    modelId,
  );
}

// Seed a video model's spec from the family registry only if it has none yet (never clobber user edits).
export function seedGenerationParams(modelId: string): void {
  const db = getDb();
  const row = db
    .prepare('SELECT id, api_model_id, capabilities, generation_params FROM models WHERE id = ?')
    .get(modelId) as
    | { id: string; api_model_id: string; capabilities: string; generation_params: string | null }
    | undefined;
  if (!row || row.generation_params) return;

  let caps: string[] = [];
  try {
    const parsed = JSON.parse(row.capabilities);
    if (Array.isArray(parsed)) caps = parsed;
  } catch {
    /* malformed caps → treat as none */
  }
  if (!caps.includes('video_generation')) return; // video only for now

  setModelGenerationParams(row.id, defaultVideoSpecFor(row.api_model_id));
  logger.info('Seeded generation params', { modelId: row.id, apiModelId: row.api_model_id });
}

// Boot backfill: seed any video model that lacks a spec.
export function backfillGenerationParams(): void {
  const db = getDb();
  const rows = db
    .prepare("SELECT id FROM models WHERE generation_params IS NULL AND capabilities LIKE '%video_generation%'")
    .all() as Array<{ id: string }>;
  if (rows.length === 0) {
    logger.info('Generation params backfill: nothing to seed');
    return;
  }
  for (const r of rows) seedGenerationParams(r.id);
  logger.info('Generation params backfill complete', { seeded: rows.length });
}
