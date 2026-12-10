// What a picture model can do on its connection (a code table: it depends on the connection too), and THE check of an ask.
import { settingsPath } from '@dojo/shared';
import { speaksGeminiApi } from '../agent/model-contract.js';
import type { InputFile } from './image-inputs.js';
import { getDb } from '../db/connection.js';
import * as effectFs from '../agent/effects/fs.js';
import { imagePixelDimensions } from '../memory/budget.js';

export type ImageShape = 'gemini' | 'chat-completions';
export type ImageTask = 'make' | 'upscale' | 'layers' | 'cut_out' | 'map';

export interface ImageAbilities {
  formats: Array<'png' | 'jpeg' | 'svg'>;   // [] = no type can be asked; a picture comes back in whatever type the model sends
  transparent: boolean;
  sizes: string[];            // [] = the model's own size only
  pictures: number;           // input pictures; 0 = none
  pictureTypes: string[];     // MIME types taken as input pictures
  videos: number;             // input video files; 0 = none
  youtube: boolean;
  mask: boolean;
  search: boolean;
  thinking: boolean;          // takes a thinking level (effort low or high)
  tasks: ImageTask[];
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
];

// What is known to work for a model with no row: a picture from words, and on Gemini at least 3 input pictures.
const DEFAULT_ABILITIES: Record<ImageShape, ImageAbilities> = {
  'gemini': { formats: [], transparent: false, sizes: [], pictures: 3, pictureTypes: GEMINI_PICTURES,
    videos: 0, youtube: false, mask: false, search: false, thinking: false, tasks: ['make'] },
  'chat-completions': { formats: [], transparent: false, sizes: [], pictures: 0, pictureTypes: OPENAI_PICTURES,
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
  if (pixels && [pixels[1], pixels[2]].some((n) => +n < 512 || +n > 2048)) return 'A size in pixels takes 512 to 2048 on each side, such as 1200x800. For a shape outside that, leave size out and pass the nearest aspect_ratio.';
  if (pixels && a.aspectRatio) return 'A size in pixels sets the shape itself: leave aspect_ratio out.';
  if (a.transparent && a.format === 'jpeg') return 'A see-through background needs png or svg, not jpeg.';
  if (a.format === 'svg' && (a.mask || onPictures)) return 'SVG cannot be combined with a mask, an upscale, layers, cut_out or map.';
  if (onPictures && a.task !== 'upscale' && a.format !== null) return 'layers and cut_out make see-through PNG files and map makes a JPEG picture: leave format out.';
  if (a.mask && (onPictures || a.pictures.length !== 1 || a.videos.length > 0 || a.youtube)) {
    return 'A mask edit is task make with exactly one picture in inputs, no video and no youtube_link.';
  }
  if (onPictures && a.pictures.length === 0) return 'upscale, layers, cut_out and map work on a picture: pass at least one picture in inputs.';
  if (onPictures && (a.videos.length > 0 || a.youtube)) return 'upscale, layers, cut_out and map work on pictures only: no video and no youtube_link.';
  if (a.task === 'upscale' && a.size !== null && !['2K', '4K', '8K'].includes(a.size)) return 'upscale makes 2K, 4K or 8K; leave size out for 2K.';
  if (a.task === 'upscale' && a.size === '8K' && a.pictures.length > 1) return 'An 8K upscale takes one picture per call: call image_create once for each picture.';
  // Google refuses 8K from a 1K picture and makes it from a 2K one (about 4 megapixels).
  const px = a.task === 'upscale' && a.size === '8K' ? a.pictures.map((p) => imagePixelDimensions(effectFs.readFileSync(p.path))).find((d) => d && d.width * d.height < 4_000_000) : null;
  if (px) return `An 8K upscale needs a picture of at least 2K (about 4 megapixels, such as 2048x2048), and this one is ${px.width}x${px.height}. Upscale it to 2K first, then upscale that file to 8K.`;
  if (a.webSearch && (a.format === 'svg' || a.mask || a.task === 'upscale')) return 'web_search cannot be combined with SVG, a mask or an upscale.';
  return null;
}

/** What the ask needs that this connection lacks, in plain words. */
function missingAbilities(a: ImageAsk, can: ImageAbilities): string[] {
  const miss: string[] = [];
  if (!(can.tasks as string[]).includes(a.task)) miss.push(`the ${a.task} task`);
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
  return [
    `a picture from a description${can.pictures ? ` or from up to ${can.pictures} input pictures` : ''}`,
    can.formats.length && `${listWords(can.formats.map((f) => f.toUpperCase()))} files`,
    can.transparent && 'see-through backgrounds',
    can.sizes.length && `sizes ${listWords(can.sizes)}`,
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
  const row = imageRow(shape, model.apiModelId);
  const can = row ?? DEFAULT_ABILITIES[shape];
  const missing = missingAbilities(ask, can);
  if (missing.length === 0) return null;
  const google = shape === 'chat-completions' ? imageRow('gemini', model.apiModelId) : null;
  const googleLine = google && missingAbilities(ask, google).length === 0
    ? `The same model through a Google (images) connection can do all of it: the owner adds one in ${settingsPath('providers')} with a paid Google AI Studio key and picks the model there. `
    : '';
  const said = row ? `The image model chosen in Settings (${model.name}) cannot do ${listWords(missing)} on its connection. What it can do: ${canSentence(can)}.`
    : `Through this connection the Dojo only knows how to ask ${model.name} for ${canSentence(can)}; it does not know whether the model can do ${listWords(missing)}, so the call was not sent.`;
  return `${said} ${googleLine}Nothing was started or charged. Tell ${asker} so, or call image_create again without ${listWords(missing)}.`;
}
