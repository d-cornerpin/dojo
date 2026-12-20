import * as effectFs from '../agent/effects/fs.js';
import path from 'node:path';
import { createLogger } from '../logger.js';

const logger = createLogger('office-pptx');

// PowerPoint generation: a deck-level theme (colors, font pair, 4:3 or 16:9), seven layout presets (title,
// content, two_column, comparison, big_stat, image, blank) that auto-place content, free-form `elements[]`
// per slide with explicit x/y/w/h, rich text runs, lists, speaker notes and background overrides. A slide
// with only `{ title, body }` renders with no theme changes.

export interface PptxTheme {
  /** Brand primary color (hex without #). Used for titles + accent shapes when nothing more specific is set. */
  primary?: string;
  /** Secondary color. */
  secondary?: string;
  /** Accent color (e.g. for callouts, dividers). */
  accent?: string;
  /** Slide background color. */
  background?: string;
  /** Body text color. */
  text?: string;
  /** Title font. */
  title_font?: string;
  /** Body font. */
  body_font?: string;
  /** Slide size. 'wide' = 16:9 (LAYOUT_WIDE), 'standard' = 4:3 (LAYOUT_4x3). Default 'wide'. */
  slide_size?: 'standard' | 'wide';
}

type PptxTextRun = string | {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  size?: number;
  font?: string;
  /** When true, this run starts on a new line. */
  break?: boolean;
  /** Hyperlink URL. */
  url?: string;
};

/** Plain string or array of runs for mixed-formatting text. */
type PptxTextContent = string | string[] | PptxTextRun[];

interface PptxTextBox {
  type: 'text';
  text: PptxTextContent;
  /** Inches. If omitted, the slide layout's defaults apply. */
  x?: number; y?: number; w?: number; h?: number;
  font_size?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  align?: 'left' | 'center' | 'right' | 'justify';
  v_align?: 'top' | 'middle' | 'bottom';
  /** Bullet rendering: true = unordered bullet, 'numbered' = 1. 2. 3., false/omitted = no bullets. */
  bullet?: boolean | 'numbered';
  fill_hex?: string;
  font_face?: string;
}

interface PptxShape {
  type: 'shape';
  shape_type: 'rect' | 'rounded_rect' | 'ellipse' | 'triangle' | 'line' | 'arrow';
  x: number; y: number; w: number; h: number;
  fill_hex?: string;
  border_hex?: string;
  border_pt?: number;
  /** Optional text rendered inside the shape. */
  text?: PptxTextContent;
  text_color?: string;
  text_size?: number;
  text_align?: 'left' | 'center' | 'right';
  text_v_align?: 'top' | 'middle' | 'bottom';
}

interface PptxImage {
  type: 'image';
  /** Absolute path to a local file. */
  path?: string;
  /** Remote URL. */
  url?: string;
  /** Base64-encoded data (no data: prefix). */
  data?: string;
  x: number; y: number; w: number; h: number;
  alt?: string;
  /** 'contain' fits inside w/h preserving aspect; 'cover' fills (may crop); default lets pptxgenjs handle it. */
  sizing?: 'contain' | 'cover';
}

interface PptxTable {
  type: 'table';
  rows: PptxTextContent[][];
  x: number; y: number; w: number; h: number;
  /** Apply bold + accent fill to the first row. Default true. */
  header_row?: boolean;
  /** Header row fill hex; defaults to theme.primary or a light grey. */
  header_fill_hex?: string;
  /** Per-column widths in inches. Must sum to roughly w. */
  col_widths?: number[];
}

type PptxElement = PptxTextBox | PptxShape | PptxImage | PptxTable;

export interface PptxSlide {
  /** Layout preset. 'blank' = no auto-placed content; use `elements` directly. Default 'content' when title+body are present, 'blank' when only `elements` is given. */
  layout?: 'title' | 'content' | 'two_column' | 'comparison' | 'big_stat' | 'image' | 'blank';
  // Layout-driven content (auto-placed):
  title?: PptxTextContent;
  subtitle?: PptxTextContent;
  /** Body content. For 'content' layout: string or string[] (bullets). For 'comparison'/'two_column': use body_left/body_right instead. */
  body?: PptxTextContent;
  body_left?: PptxTextContent;
  body_right?: PptxTextContent;
  /** Image source for the 'image' layout. */
  image_path?: string;
  image_url?: string;
  /** Large centered statistic for the 'big_stat' layout. */
  stat_value?: string;
  stat_label?: string;
  // Free-form override path:
  elements?: PptxElement[];
  /** Speaker notes for this slide. */
  notes?: string;
  /** Override the slide background color. */
  background_hex?: string;
}

export interface PptxOptions {
  theme?: PptxTheme;
}

/** Resolved theme with defaults applied. */
interface ResolvedTheme {
  primary: string;
  secondary: string;
  accent: string;
  background: string;
  text: string;
  titleFont: string;
  bodyFont: string;
  slideSize: 'standard' | 'wide';
}

function resolveTheme(theme: PptxTheme | undefined): ResolvedTheme {
  return {
    primary:    theme?.primary    ?? '2E75B6',
    secondary:  theme?.secondary  ?? '4F81BD',
    accent:     theme?.accent     ?? 'C0504D',
    background: theme?.background ?? 'FFFFFF',
    text:       theme?.text       ?? '262626',
    titleFont:  theme?.title_font ?? 'Calibri',
    bodyFont:   theme?.body_font  ?? 'Calibri',
    slideSize:  theme?.slide_size ?? 'wide',
  };
}

/** Map our agent-facing align value to pptxgenjs's string. */
function pptxAlign(a?: 'left' | 'center' | 'right' | 'justify'): 'left' | 'center' | 'right' | 'justify' | undefined {
  return a;
}

/** Convert PptxTextContent → array of runs that pptxgenjs.addText understands. */
function pptxRuns(content: PptxTextContent | undefined, defaultColor: string, defaultFont: string): unknown {
  if (content === undefined || content === null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content);
  // Array of strings → each becomes a line with break:true
  if ((content as unknown[]).every((c) => typeof c === 'string')) {
    return (content as string[]).map((s, i) => ({
      text: s,
      options: { breakLine: i < content.length - 1, color: defaultColor, fontFace: defaultFont },
    }));
  }
  // Array of run objects.
  return (content as PptxTextRun[]).map((r) => {
    if (typeof r === 'string') return { text: r, options: { color: defaultColor, fontFace: defaultFont } };
    return {
      text: r.text,
      options: {
        bold: r.bold,
        italic: r.italic,
        underline: r.underline ? { style: 'sng' } : undefined,
        color: r.color ?? defaultColor,
        fontSize: r.size,
        fontFace: r.font ?? defaultFont,
        breakLine: r.break,
        hyperlink: r.url ? { url: r.url } : undefined,
      },
    };
  });
}

/** Map shape_type → pptxgenjs ShapeType. Tolerant of pptxgenjs version differences. */
function pptxShapeType(docx: any, kind: PptxShape['shape_type']): unknown { // eslint-disable-line @typescript-eslint/no-explicit-any
  const map: Record<string, string> = {
    rect: 'rect',
    rounded_rect: 'roundRect',
    ellipse: 'ellipse',
    triangle: 'triangle',
    line: 'line',
    arrow: 'rightArrow',
  };
  // pptxgenjs exposes shape constants on the constructor as `ShapeType`.
  return docx.ShapeType?.[map[kind]] ?? map[kind];
}

/** Render one PptxElement onto a slide; `s` is the pptxgenjs slide handle. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function renderPptxElement(PptxGenJS: any, s: any, el: PptxElement, theme: ResolvedTheme, pictures: Pictures): void {
  switch (el.type) {
    case 'text': {
      const runs = pptxRuns(el.text, el.color ?? theme.text, el.font_face ?? theme.bodyFont);
      s.addText(runs, {
        x: el.x ?? 0.5, y: el.y ?? 0.5, w: el.w ?? 9, h: el.h ?? 1,
        fontSize: el.font_size,
        bold: el.bold,
        italic: el.italic,
        color: el.color ?? theme.text,
        align: pptxAlign(el.align),
        valign: el.v_align,
        bullet: el.bullet === true ? true : el.bullet === 'numbered' ? { type: 'number' } : undefined,
        fill: el.fill_hex ? { color: el.fill_hex } : undefined,
        fontFace: el.font_face ?? theme.bodyFont,
      });
      return;
    }
    case 'shape': {
      const shapeKind = pptxShapeType(PptxGenJS, el.shape_type);
      s.addShape(shapeKind, {
        x: el.x, y: el.y, w: el.w, h: el.h,
        fill: el.fill_hex ? { color: el.fill_hex } : undefined,
        line: el.border_hex ? { color: el.border_hex, width: el.border_pt ?? 1 } : undefined,
      });
      if (el.text !== undefined) {
        // Text-in-shape is a text box overlaid at the same coordinates: pptxgenjs only takes text on a
        // shape at addShape time in its newer API, and the overlay works across versions.
        s.addText(pptxRuns(el.text, el.text_color ?? theme.text, theme.bodyFont), {
          x: el.x, y: el.y, w: el.w, h: el.h,
          fontSize: el.text_size,
          color: el.text_color ?? theme.text,
          align: pptxAlign(el.text_align),
          valign: el.text_v_align,
        });
      }
      return;
    }
    case 'image': {
      const opts: Record<string, unknown> = { x: el.x, y: el.y, w: el.w, h: el.h };
      if (el.path || el.url) Object.assign(opts, pptxPicture(el.path, el.url, pictures));
      else if (el.data) opts.data = `data:image/png;base64,${el.data}`;
      if (el.alt) opts.altText = el.alt;
      if (el.sizing === 'contain') opts.sizing = { type: 'contain', w: el.w, h: el.h };
      else if (el.sizing === 'cover') opts.sizing = { type: 'cover', w: el.w, h: el.h };
      try {
        s.addImage(opts);
      } catch (err) {
        logger.warn('PPTX image element failed to render', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    case 'table': {
      const headerRow = el.header_row !== false;
      const headerFill = el.header_fill_hex ?? theme.primary;
      const rows = el.rows.map((row, rIdx) => row.map((cell) => {
        const isHeader = headerRow && rIdx === 0;
        const cellRuns = pptxRuns(cell, isHeader ? 'FFFFFF' : theme.text, theme.bodyFont);
        // pptxgenjs cell format: { text, options }
        return {
          text: cellRuns,
          options: {
            bold: isHeader || undefined,
            fill: isHeader ? { color: headerFill } : undefined,
            color: isHeader ? 'FFFFFF' : theme.text,
            fontFace: theme.bodyFont,
            valign: 'middle' as const,
          },
        };
      }));
      s.addTable(rows, {
        x: el.x, y: el.y, w: el.w, h: el.h,
        colW: el.col_widths,
        border: { type: 'solid', pt: 1, color: 'CCCCCC' },
      });
      return;
    }
  }
}

/** Auto-place layout-driven content (title, body, ...) before free-form `elements[]` render on top. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function placeLayoutContent(PptxGenJS: any, s: any, slide: PptxSlide, theme: ResolvedTheme, slideW: number, pictures: Pictures): void {
  // The seven layouts each have a default content placement. Anything
  // the slide also supplies via `elements` gets rendered AFTER, on top.
  const layout = slide.layout ?? (slide.elements && slide.title === undefined ? 'blank' : 'content');
  const midX = slideW / 2;
  switch (layout) {
    case 'blank':
      return;
    case 'title': {
      if (slide.title !== undefined) {
        s.addText(pptxRuns(slide.title, theme.primary, theme.titleFont), {
          x: 0.5, y: 2.2, w: slideW - 1, h: 1.5,
          fontSize: 44, bold: true, align: 'center', color: theme.primary, fontFace: theme.titleFont,
        });
      }
      if (slide.subtitle !== undefined) {
        s.addText(pptxRuns(slide.subtitle, theme.text, theme.bodyFont), {
          x: 0.5, y: 3.8, w: slideW - 1, h: 0.8,
          fontSize: 22, align: 'center', color: theme.text, fontFace: theme.bodyFont,
        });
      }
      return;
    }
    case 'content': {
      if (slide.title !== undefined) {
        s.addText(pptxRuns(slide.title, theme.primary, theme.titleFont), {
          x: 0.5, y: 0.3, w: slideW - 1, h: 0.9,
          fontSize: 32, bold: true, color: theme.primary, fontFace: theme.titleFont,
        });
      }
      if (slide.body !== undefined) {
        const isBullets = Array.isArray(slide.body) && slide.body.every((b) => typeof b === 'string');
        s.addText(pptxRuns(slide.body, theme.text, theme.bodyFont), {
          x: 0.5, y: 1.3, w: slideW - 1, h: 4.5,
          fontSize: 18, color: theme.text, fontFace: theme.bodyFont,
          bullet: isBullets ? true : undefined,
        });
      }
      return;
    }
    case 'two_column': {
      if (slide.title !== undefined) {
        s.addText(pptxRuns(slide.title, theme.primary, theme.titleFont), {
          x: 0.5, y: 0.3, w: slideW - 1, h: 0.9,
          fontSize: 32, bold: true, color: theme.primary, fontFace: theme.titleFont,
        });
      }
      const colW = (slideW - 1.5) / 2;
      const isLeftBullets = Array.isArray(slide.body_left) && (slide.body_left as unknown[]).every((b) => typeof b === 'string');
      const isRightBullets = Array.isArray(slide.body_right) && (slide.body_right as unknown[]).every((b) => typeof b === 'string');
      if (slide.body_left !== undefined) {
        s.addText(pptxRuns(slide.body_left, theme.text, theme.bodyFont), {
          x: 0.5, y: 1.3, w: colW, h: 4.5, fontSize: 18, color: theme.text, fontFace: theme.bodyFont,
          bullet: isLeftBullets ? true : undefined,
        });
      }
      if (slide.body_right !== undefined) {
        s.addText(pptxRuns(slide.body_right, theme.text, theme.bodyFont), {
          x: 0.5 + colW + 0.5, y: 1.3, w: colW, h: 4.5, fontSize: 18, color: theme.text, fontFace: theme.bodyFont,
          bullet: isRightBullets ? true : undefined,
        });
      }
      return;
    }
    case 'comparison': {
      // Same as two_column but with column headers and a vertical
      // divider line drawn between the two halves.
      if (slide.title !== undefined) {
        s.addText(pptxRuns(slide.title, theme.primary, theme.titleFont), {
          x: 0.5, y: 0.3, w: slideW - 1, h: 0.9,
          fontSize: 32, bold: true, color: theme.primary, fontFace: theme.titleFont,
        });
      }
      const colW = (slideW - 1.5) / 2;
      s.addShape(pptxShapeType(PptxGenJS, 'line'), {
        x: midX, y: 1.3, w: 0, h: 4.5,
        line: { color: theme.accent, width: 1 },
      });
      if (slide.body_left !== undefined) {
        const isLeftBullets = Array.isArray(slide.body_left) && (slide.body_left as unknown[]).every((b) => typeof b === 'string');
        s.addText(pptxRuns(slide.body_left, theme.text, theme.bodyFont), {
          x: 0.5, y: 1.3, w: colW, h: 4.5, fontSize: 18, color: theme.text, fontFace: theme.bodyFont,
          bullet: isLeftBullets ? true : undefined,
        });
      }
      if (slide.body_right !== undefined) {
        const isRightBullets = Array.isArray(slide.body_right) && (slide.body_right as unknown[]).every((b) => typeof b === 'string');
        s.addText(pptxRuns(slide.body_right, theme.text, theme.bodyFont), {
          x: 0.5 + colW + 0.5, y: 1.3, w: colW, h: 4.5, fontSize: 18, color: theme.text, fontFace: theme.bodyFont,
          bullet: isRightBullets ? true : undefined,
        });
      }
      return;
    }
    case 'big_stat': {
      if (slide.title !== undefined) {
        s.addText(pptxRuns(slide.title, theme.text, theme.bodyFont), {
          x: 0.5, y: 0.3, w: slideW - 1, h: 0.7,
          fontSize: 20, align: 'center', color: theme.text, fontFace: theme.bodyFont,
        });
      }
      if (slide.stat_value !== undefined) {
        s.addText(slide.stat_value, {
          x: 0.5, y: 1.5, w: slideW - 1, h: 2.5,
          fontSize: 120, bold: true, align: 'center', color: theme.primary, fontFace: theme.titleFont,
        });
      }
      if (slide.stat_label !== undefined) {
        s.addText(pptxRuns(slide.stat_label, theme.text, theme.bodyFont), {
          x: 0.5, y: 4.2, w: slideW - 1, h: 0.8,
          fontSize: 24, align: 'center', color: theme.text, fontFace: theme.bodyFont,
        });
      }
      return;
    }
    case 'image': {
      if (slide.title !== undefined) {
        s.addText(pptxRuns(slide.title, theme.primary, theme.titleFont), {
          x: 0.5, y: 0.3, w: slideW - 1, h: 0.7,
          fontSize: 28, bold: true, color: theme.primary, fontFace: theme.titleFont,
        });
      }
      if (slide.image_path || slide.image_url) {
        s.addImage({
          ...pptxPicture(slide.image_path, slide.image_url, pictures),
          x: 1, y: 1.2, w: slideW - 2, h: 4.5,
          sizing: { type: 'contain', w: slideW - 2, h: 4.5 },
        });
      }
      if (slide.body !== undefined) {
        s.addText(pptxRuns(slide.body, theme.text, theme.bodyFont), {
          x: 0.5, y: 6, w: slideW - 1, h: 0.8,
          fontSize: 16, align: 'center', color: theme.text, fontFace: theme.bodyFont,
        });
      }
      return;
    }
  }
}

type Pictures = Map<string, string>;

/** A picture for the deck, always as bytes: a file on this Mac is read through the call's file capability, so a file
 *  the gate did not grant is never embedded; a web address was downloaded by `downloadPictures`. */
function pptxPicture(file: string | undefined, url: string | undefined, pictures: Pictures): { data: string } {
  if (!file) return { data: pictures.get(url ?? '') ?? '' };
  const ext = path.extname(file).slice(1).toLowerCase() || 'png';
  return { data: `image/${ext === 'svg' ? 'svg+xml' : ext};base64,${effectFs.readFileSync(file).toString('base64')}` };
}

/** Each distinct picture address is fetched once, with a time limit; one that fails ends the call with its reason. */
async function downloadPictures(addresses: string[]): Promise<Pictures> {
  const pictures: Pictures = new Map();
  for (const address of new Set(addresses)) {
    try {
      const res = await fetch(address, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`the answer was ${res.status}`);
      const type = res.headers.get('content-type')?.split(';')[0].trim() || `image/${path.extname(new URL(address).pathname).slice(1).toLowerCase() || 'png'}`;
      pictures.set(address, `${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`);
    } catch (err) {
      throw new Error(`the picture at ${address} could not be downloaded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return pictures;
}

export async function generatePptxBuffer(
  slides: PptxSlide[],
  options: PptxOptions = {},
): Promise<Buffer> {
  const addresses = slides.flatMap((s) => [s.image_url, ...(s.elements ?? []).map((e) => (e.type === 'image' ? e.url : undefined))]).filter((u): u is string => !!u);
  const notWeb = addresses.find((u) => !/^https?:\/\//.test(u));
  if (notWeb) throw new Error(`${notWeb} is not a web address (http:// or https://); pass a file on this Mac as path or image_path instead.`);
  const pictures = await downloadPictures(addresses);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pptxMod: any = await import('pptxgenjs');
  // pptxgenjs ships as a CJS module with a default export class. The
  // ESM/CJS interop can layer the class one or two levels deep depending
  // on the loader (tsx differs from plain Node here). Unwrap until we
  // hit a constructor.
  let PptxGenJS: any = pptxMod; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let i = 0; i < 3 && typeof PptxGenJS !== 'function'; i++) {
    PptxGenJS = PptxGenJS?.default ?? PptxGenJS;
  }
  if (typeof PptxGenJS !== 'function') {
    throw new Error('pptxgenjs did not expose a constructor: module shape changed?');
  }
  const pptx = new PptxGenJS();
  pptx.author = 'DOJO';
  pptx.company = '';
  pptx.title = '';

  const theme = resolveTheme(options.theme);
  pptx.layout = theme.slideSize === 'standard' ? 'LAYOUT_4x3' : 'LAYOUT_WIDE';

  // pptxgenjs maps LAYOUT_4x3 to 10x7.5 and LAYOUT_WIDE to 13.333x7.5.
  const slideW = theme.slideSize === 'standard' ? 10 : 13.333;

  for (const slide of slides) {
    const s = pptx.addSlide();
    if (slide.background_hex) {
      s.background = { color: slide.background_hex };
    } else if (theme.background && theme.background !== 'FFFFFF') {
      s.background = { color: theme.background };
    }
    placeLayoutContent(PptxGenJS, s, slide, theme, slideW, pictures);
    if (slide.elements) {
      for (const el of slide.elements) {
        renderPptxElement(PptxGenJS, s, el, theme, pictures);
      }
    }
    if (slide.notes) s.addNotes(slide.notes);
  }

  const arrayBuffer = await pptx.write({ outputType: 'arraybuffer' }) as ArrayBuffer;
  return Buffer.from(arrayBuffer);
}
