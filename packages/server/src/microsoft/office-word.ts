import * as effectFs from '../agent/effects/fs.js';
import path from 'node:path';
import { createLogger } from '../logger.js';
import JSZip from 'jszip';
import { splitDocumentXml } from './office-xml-edit.js';

const logger = createLogger('office-word');

// Word document schema: the canonical shape an agent passes to office_create_word_document and its append
// and insert siblings. Defaults are US Letter and Arial 12pt. Tables set width, columnWidths and per-cell
// width in DXA plus cell margins (without all of them Word collapses columns to one character for content
// lacking spaces). Heading styles carry outlineLevel so the navigation pane and Table of Contents work.
// Lists use docx-js numbering refs, not raw unicode bullets (those break list semantics in some Word
// versions and screen readers).

interface TextRunSpec {
  /**
   * Kind of run inside a rich paragraph.
   * - text: plain styled text
   * - hyperlink: clickable link (external `url` OR internal `bookmark`)
   * - footnote_ref: superscript number referencing a footnote (must
   *   match a key in WordDocOptions.footnotes)
   * - page_number: live page number field (use only inside a footer/header)
   * - page_count: live total page count field (use only inside footer/header)
   * - line_break: soft break within the same paragraph
   * - tab: tab character (use with paragraph.tab_stops for alignment)
   * - tracked_insert: text marked as an insertion (tracked change). The
   *   recipient sees it as an editorial insertion they can accept or
   *   reject in Word.
   * - tracked_delete: text marked as a deletion (tracked change).
   *   Renders as strikethrough until the recipient accepts the change.
   */
  kind:
    | 'text'
    | 'hyperlink'
    | 'footnote_ref'
    | 'page_number'
    | 'page_count'
    | 'line_break'
    | 'tab'
    | 'tracked_insert'
    | 'tracked_delete';
  text?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Hex color without leading '#', e.g. '2E75B6' */
  color?: string;
  /** Font size in points (note: docx uses half-points internally, we convert). */
  size_pt?: number;
  font?: string;
  /** External hyperlink target. */
  url?: string;
  /** Internal hyperlink anchor (use with a `bookmark` set somewhere in the doc). */
  bookmark?: string;
  /** Footnote ID matching a key in WordDocOptions.footnotes. */
  footnote_id?: string | number;
  /** Override the revision author (only for tracked_insert / tracked_delete). Falls back to WordDocOptions.revision_author or 'Claude'. */
  revision_author?: string;
  /** Override the revision date in ISO 8601 (only for tracked_insert / tracked_delete). Falls back to now. */
  revision_date?: string;
}

interface TableCellSpec {
  text?: string;
  bold?: boolean;
  italic?: boolean;
  /** Cell background as hex, e.g. 'D5E8F0'. */
  shading_hex?: string;
  align?: 'left' | 'center' | 'right' | 'justified';
}

type TableCellInput = string | TableCellSpec;

export interface ContentBlock {
  type:
    | 'heading'
    | 'paragraph'
    | 'paragraph_rich'
    | 'table'
    | 'bullet_list'
    | 'numbered_list'
    | 'page_break'
    | 'image'
    | 'toc';

  // ── shared ──
  text?: string;

  // ── heading ──
  level?: number;

  // ── paragraph + paragraph_rich + bullet/numbered list items ──
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: 'left' | 'center' | 'right' | 'justified';
  font?: string;
  size_pt?: number;
  color?: string;
  /** Anchor name for internal hyperlinks targeting this paragraph. */
  bookmark?: string;
  /**
   * Tab stops on this paragraph. Use with `runs` of kind 'tab' or with
   * embedded \t in plain text to align content at the stop. `position`:
   *   - 'right_margin' = MAX (typical for right-aligned dates etc.)
   *   - number = DXA position
   * `leader`: 'dot' produces a dot leader (chapter ......... 3).
   */
  tab_stops?: Array<{
    position: 'right_margin' | number;
    align?: 'left' | 'right' | 'center';
    leader?: 'dot' | 'hyphen' | 'underscore' | 'none';
  }>;

  // ── paragraph_rich ──
  runs?: TextRunSpec[];

  // ── table ──
  /** 2D rows. Each cell can be a plain string or a TableCellSpec. First row is treated as header (bold + shaded). */
  rows?: TableCellInput[][];
  /** Optional column-width override in DXA. If omitted, columns are sized evenly to fit the content area. Length MUST equal the column count. */
  column_widths_dxa?: number[];
  /** Header row shading as hex (default 'D5E8F0'). Set to '' to disable header shading. */
  header_shading_hex?: string;
  /** Border color hex (default 'CCCCCC'). Set to '' to disable borders. */
  border_color_hex?: string;
  /** First-row gets bold text (default true). */
  first_row_bold?: boolean;

  // ── bullet_list / numbered_list ──
  items?: string[];

  // ── image ──
  /** Absolute path on disk to the image file. */
  path?: string;
  /** Display width in inches. */
  width_in?: number;
  /** Display height in inches. */
  height_in?: number;
  /** Alt text for accessibility. */
  alt?: string;
  /** Image format (png/jpg/gif/bmp/svg). If omitted, derived from the file extension. */
  image_type?: 'png' | 'jpg' | 'jpeg' | 'gif' | 'bmp' | 'svg';

  // ── toc ──
  /** Title rendered above the auto-generated table of contents. */
  toc_title?: string;
  /** Heading levels to include, e.g. '1-3' (default). */
  toc_heading_levels?: string;
}

/** Top-level document options for office_create_word_document. */
export interface WordDocOptions {
  /** Default 'letter'. */
  page_size?: 'letter' | 'a4' | 'legal' | 'tabloid';
  /** Default 'portrait'. */
  orientation?: 'portrait' | 'landscape';
  /** Page margin in inches (uniform on all sides). Default 1. */
  margin_in?: number;
  /** Default font, e.g. 'Arial' (default), 'Calibri', 'Times New Roman'. */
  default_font?: string;
  /** Default font size in points (default 12). */
  default_font_size_pt?: number;
  /** Content blocks rendered in the page header (top of every page). */
  header?: ContentBlock[];
  /** Content blocks rendered in the page footer (bottom of every page). */
  footer?: ContentBlock[];
  /** Shortcut: when true, appends a centered "Page X of Y" line to the footer. */
  footer_includes_page_number?: boolean;
  /** Footnote definitions keyed by id. Reference them in paragraph_rich runs via { kind: 'footnote_ref', footnote_id }. */
  footnotes?: Record<string, string>;
  /** Multi-column layout (newsletters/brochures). */
  columns?: { count: number; equal_width?: boolean; space_dxa?: number; separate?: boolean };
  /** Convert straight quotes ('", "") to smart quotes (', ', ", ") throughout the document. Default false (preserves backward compatibility). */
  smart_quotes?: boolean;
  /** Default author name for tracked-change runs. Default 'Claude'. */
  revision_author?: string;
}

/**
 * Smart-quote normalization: a straight quote after whitespace, opening punctuation or at the start of a
 * string opens; any other closes. Off by default so code samples and technical content stay literal.
 */
export function smartenQuotes(text: string): string {
  if (!text) return text;
  return text
    .replace(/(^|[\s(\[{<])"/g, '$1“')         // opening double
    .replace(/"/g, '”')                            // closing double
    .replace(/(^|[\s(\[{<])'/g, '$1‘')           // opening single
    .replace(/'/g, '’');                           // closing single / apostrophe
}

// ── Word Document Generation ──

// Office packages are dynamically imported since they may not be installed yet; they are typed `any`
// because they are optional runtime dependencies.

/** Page dimensions in DXA (1440 DXA = 1 inch). Defaults to US Letter; docx-js's own default is A4. */
export const PAGE_SIZES_DXA: Record<string, { width: number; height: number }> = {
  letter:  { width: 12240, height: 15840 },
  a4:      { width: 11906, height: 16838 },
  legal:   { width: 12240, height: 20160 },
  tabloid: { width: 15840, height: 24480 },
};

/** Content width in DXA: page width minus left and right margin, for full-width tables and column math. */
export function contentWidthDxa(pageW: number, marginInches: number): number {
  return pageW - Math.round(marginInches * 1440 * 2);
}

/** Map the agent-friendly align string to docx-js AlignmentType. */
function resolveAlign(docx: any, align?: string): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (align) {
    case 'center':    return docx.AlignmentType.CENTER;
    case 'right':     return docx.AlignmentType.RIGHT;
    case 'justified': return docx.AlignmentType.JUSTIFIED;
    case 'left':
    default:          return docx.AlignmentType.LEFT;
  }
}

/**
 * Styles config for the Document: overrides Heading 1/2/3 to use the chosen default font and include
 * outlineLevel (needed for Word's navigation pane and Table of Contents).
 */
function buildStylesConfig(docx: any, defaultFont: string, defaultSizeHalfPt: number): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
    default: {
      document: { run: { font: defaultFont, size: defaultSizeHalfPt } },
    },
    paragraphStyles: [
      {
        id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 36, bold: true, font: defaultFont, color: '000000' },
        paragraph: { spacing: { before: 240, after: 240 }, outlineLevel: 0 },
      },
      {
        id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 32, bold: true, font: defaultFont, color: '000000' },
        paragraph: { spacing: { before: 200, after: 200 }, outlineLevel: 1 },
      },
      {
        id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 28, bold: true, font: defaultFont, color: '000000' },
        paragraph: { spacing: { before: 160, after: 160 }, outlineLevel: 2 },
      },
    ],
  };
}

/** Numbering config with refs 'bullets' and 'numbers', indented 0.5" with a 0.25" hanging indent. */
function buildNumberingConfig(docx: any): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
    config: [
      {
        reference: 'bullets',
        levels: [{
          level: 0, format: docx.LevelFormat.BULLET, text: '•',
          alignment: docx.AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 720, hanging: 360 } } },
        }],
      },
      {
        reference: 'numbers',
        levels: [{
          level: 0, format: docx.LevelFormat.DECIMAL, text: '%1.',
          alignment: docx.AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 720, hanging: 360 } } },
        }],
      },
    ],
  };
}

/** Convert a TextRunSpec into a docx-js run object, or null if the spec is invalid for its kind. */
function buildRunFromSpec(
  docx: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  spec: TextRunSpec,
  defaultFont: string,
  ctx?: { smartQuotes?: boolean; revisionAuthor?: string },
): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  const formatting = {
    bold: spec.bold ?? false,
    italics: spec.italic ?? false,
    underline: spec.underline ? {} : undefined,
    color: spec.color,
    size: spec.size_pt ? Math.round(spec.size_pt * 2) : undefined,
    font: spec.font ?? defaultFont,
  };
  const rawText = spec.text ?? '';
  const text = ctx?.smartQuotes ? smartenQuotes(rawText) : rawText;
  const revisionAuthor = spec.revision_author ?? ctx?.revisionAuthor ?? 'Claude';
  const revisionDate = spec.revision_date ?? new Date().toISOString();
  switch (spec.kind) {
    case 'text':
      return new docx.TextRun({ text, ...formatting });
    case 'hyperlink': {
      if (spec.url) {
        return new docx.ExternalHyperlink({
          link: spec.url,
          children: [new docx.TextRun({ text: spec.text ?? spec.url, style: 'Hyperlink', ...formatting })],
        });
      }
      if (spec.bookmark) {
        return new docx.InternalHyperlink({
          anchor: spec.bookmark,
          children: [new docx.TextRun({ text: spec.text ?? '', style: 'Hyperlink', ...formatting })],
        });
      }
      return null;
    }
    case 'footnote_ref':
      if (spec.footnote_id === undefined) return null;
      return new docx.FootnoteReferenceRun(Number(spec.footnote_id));
    case 'page_number':
      return new docx.TextRun({ children: [docx.PageNumber.CURRENT], ...formatting });
    case 'page_count':
      return new docx.TextRun({ children: [docx.PageNumber.TOTAL_PAGES], ...formatting });
    case 'line_break':
      return new docx.TextRun({ break: 1 });
    case 'tab':
      return new docx.TextRun({ children: ['\t'], ...formatting });
    case 'tracked_insert':
      // docx-js InsertedTextRun wraps a TextRun in a <w:ins> element with author and date; Word shows it as
      // an insertion the recipient can accept or reject in the Review tab.
      return new docx.InsertedTextRun({
        text,
        ...formatting,
        author: revisionAuthor,
        date: revisionDate,
        id: 0, // docx auto-assigns IDs from this seed
      });
    case 'tracked_delete':
      // DeletedTextRun emits <w:del> + <w:delText>; rendered as
      // strikethrough until the recipient accepts the change.
      return new docx.DeletedTextRun({
        text,
        ...formatting,
        author: revisionAuthor,
        date: revisionDate,
        id: 0,
      });
    default:
      return null;
  }
}

function buildTabStops(docx: any, stops: NonNullable<ContentBlock['tab_stops']>): any[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  return stops.map((s) => {
    const typeMap: Record<string, any> = { // eslint-disable-line @typescript-eslint/no-explicit-any
      left: docx.TabStopType.LEFT, right: docx.TabStopType.RIGHT, center: docx.TabStopType.CENTER,
    };
    const leaderMap: Record<string, any> = { // eslint-disable-line @typescript-eslint/no-explicit-any
      dot: docx.LeaderType.DOT, hyphen: docx.LeaderType.HYPHEN, underscore: docx.LeaderType.UNDERSCORE,
    };
    return {
      type: typeMap[s.align ?? 'left'],
      position: s.position === 'right_margin' ? docx.TabStopPosition.MAX : s.position,
      leader: s.leader && s.leader !== 'none' ? leaderMap[s.leader] : undefined,
    };
  });
}

function resolveHeadingLevel(docx: any, level?: number): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (level) {
    case 2: return docx.HeadingLevel.HEADING_2;
    case 3: return docx.HeadingLevel.HEADING_3;
    case 4: return docx.HeadingLevel.HEADING_4;
    case 5: return docx.HeadingLevel.HEADING_5;
    case 6: return docx.HeadingLevel.HEADING_6;
    case 1:
    default: return docx.HeadingLevel.HEADING_1;
  }
}

function buildTableCell(
  docx: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  input: TableCellInput,
  widthDxa: number,
  defaults: { isHeader: boolean; headerShadingHex: string; borderColorHex: string; defaultFont: string; defaultSizeHalfPt: number; firstRowBold: boolean; smartQuotes: boolean },
): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  const rawSpec: TableCellSpec = typeof input === 'string' ? { text: input } : input;
  const spec: TableCellSpec = { ...rawSpec, text: rawSpec.text };
  const borderStyle = defaults.borderColorHex
    ? { style: docx.BorderStyle.SINGLE, size: 1, color: defaults.borderColorHex }
    : { style: docx.BorderStyle.NONE, size: 0, color: 'auto' };
  const borders = { top: borderStyle, bottom: borderStyle, left: borderStyle, right: borderStyle };
  const shadingHex = spec.shading_hex
    ?? (defaults.isHeader && defaults.headerShadingHex ? defaults.headerShadingHex : undefined);
  return new docx.TableCell({
    width: { size: widthDxa, type: docx.WidthType.DXA },
    borders,
    margins: { top: 80, bottom: 80, left: 120, right: 120 },
    shading: shadingHex ? { fill: shadingHex, type: docx.ShadingType.CLEAR, color: 'auto' } : undefined,
    children: [new docx.Paragraph({
      alignment: resolveAlign(docx, spec.align),
      children: [new docx.TextRun({
        text: defaults.smartQuotes ? smartenQuotes(spec.text ?? '') : (spec.text ?? ''),
        bold: spec.bold ?? (defaults.isHeader && defaults.firstRowBold),
        italics: spec.italic ?? false,
        font: defaults.defaultFont,
        size: defaults.defaultSizeHalfPt,
      })],
    })],
  });
}

/** Render one ContentBlock into docx-js child objects (paragraphs, tables, TOC entries, list items). */
function renderBlock(
  docx: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  block: ContentBlock,
  ctx: {
    contentWidthDxa: number;
    defaultFont: string;
    defaultSizeHalfPt: number;
    smartQuotes: boolean;
    revisionAuthor: string;
  },
): unknown[] {
  const smarten = (t: string): string => ctx.smartQuotes ? smartenQuotes(t) : t;
  switch (block.type) {
    case 'heading': {
      const text = smarten(block.text ?? '');
      const runs = [new docx.TextRun({ text, bold: true, font: block.font ?? ctx.defaultFont })];
      return [new docx.Paragraph({
        heading: resolveHeadingLevel(docx, block.level),
        alignment: resolveAlign(docx, block.align),
        children: runs,
      })];
    }
    case 'paragraph': {
      const sizeHalfPt = block.size_pt ? Math.round(block.size_pt * 2) : undefined;
      const run = new docx.TextRun({
        text: smarten(block.text ?? ''),
        bold: block.bold ?? false,
        italics: block.italic ?? false,
        underline: block.underline ? {} : undefined,
        color: block.color,
        size: sizeHalfPt,
        font: block.font ?? ctx.defaultFont,
      });
      // If this paragraph is meant to be an internal-link target, wrap
      // the text run inside a Bookmark so the anchor is anchored to
      // visible content (an empty Bookmark sibling doesn't reliably
      // resolve in Word).
      const children = block.bookmark
        ? [new docx.Bookmark({ id: block.bookmark, children: [run] })]
        : [run];
      return [new docx.Paragraph({
        alignment: resolveAlign(docx, block.align),
        tabStops: block.tab_stops ? buildTabStops(docx, block.tab_stops) : undefined,
        children,
      })];
    }
    case 'paragraph_rich': {
      const runs = (block.runs ?? [])
        .map((r) => buildRunFromSpec(docx, r, block.font ?? ctx.defaultFont, { smartQuotes: ctx.smartQuotes, revisionAuthor: ctx.revisionAuthor }))
        .filter((r) => r !== null);
      // If the paragraph also defines a bookmark anchor, wrap the first
      // text run in a Bookmark element so internal hyperlinks can target
      // this paragraph.
      const children = block.bookmark
        ? [new docx.Bookmark({ id: block.bookmark, children: runs }) as unknown]
        : runs;
      return [new docx.Paragraph({
        alignment: resolveAlign(docx, block.align),
        tabStops: block.tab_stops ? buildTabStops(docx, block.tab_stops) : undefined,
        children,
      })];
    }
    case 'table': {
      const rows = block.rows ?? [];
      if (rows.length === 0) return [];
      const cols = Math.max(...rows.map((r) => r.length));
      if (cols === 0) return [];
      // Default to full-width even-column distribution. Override via
      // column_widths_dxa if the caller has a layout in mind.
      let columnWidths: number[];
      if (block.column_widths_dxa && block.column_widths_dxa.length === cols) {
        columnWidths = block.column_widths_dxa;
      } else {
        const per = Math.floor(ctx.contentWidthDxa / cols);
        columnWidths = new Array(cols).fill(per);
        // Push leftover DXA into the last column so the total matches exactly.
        columnWidths[cols - 1] += ctx.contentWidthDxa - per * cols;
      }
      const headerShadingHex = block.header_shading_hex === '' ? '' : (block.header_shading_hex ?? 'D5E8F0');
      const borderColorHex = block.border_color_hex === '' ? '' : (block.border_color_hex ?? 'CCCCCC');
      const firstRowBold = block.first_row_bold ?? true;
      const tableRows = rows.map((row, rowIdx) => new docx.TableRow({
        children: Array.from({ length: cols }).map((_, c) => buildTableCell(
          docx,
          row[c] ?? '',
          columnWidths[c],
          {
            isHeader: rowIdx === 0,
            headerShadingHex, borderColorHex,
            defaultFont: ctx.defaultFont, defaultSizeHalfPt: ctx.defaultSizeHalfPt, firstRowBold,
            smartQuotes: ctx.smartQuotes,
          },
        )),
      }));
      return [new docx.Table({
        width: { size: ctx.contentWidthDxa, type: docx.WidthType.DXA },
        columnWidths,
        rows: tableRows,
        layout: docx.TableLayoutType.FIXED,
      })];
    }
    case 'bullet_list': {
      const items = block.items ?? [];
      return items.map((item) => new docx.Paragraph({
        numbering: { reference: 'bullets', level: 0 },
        children: [new docx.TextRun({ text: smarten(item), font: ctx.defaultFont })],
      }));
    }
    case 'numbered_list': {
      const items = block.items ?? [];
      return items.map((item) => new docx.Paragraph({
        numbering: { reference: 'numbers', level: 0 },
        children: [new docx.TextRun({ text: smarten(item), font: ctx.defaultFont })],
      }));
    }
    case 'page_break':
      return [new docx.Paragraph({ children: [new docx.PageBreak()] })];
    case 'image': {
      const imgPath = block.path;
      if (!imgPath) return [];
      try {
        if (!effectFs.existsSync(imgPath)) {
          logger.warn('Word image block: file not found, skipping', { path: imgPath });
          return [];
        }
        const data = effectFs.readFileSync(imgPath);
        const ext = (block.image_type ?? path.extname(imgPath).slice(1).toLowerCase());
        const widthPx = Math.round((block.width_in ?? 3) * 96); // 1in ≈ 96px
        const heightPx = Math.round((block.height_in ?? 3) * 96);
        const altTitle = block.alt ?? path.basename(imgPath);
        return [new docx.Paragraph({
          children: [new docx.ImageRun({
            type: ext,
            data,
            transformation: { width: widthPx, height: heightPx },
            altText: { title: altTitle, description: altTitle, name: altTitle },
          })],
        })];
      } catch (err) {
        logger.warn('Word image block render failed (non-fatal)', {
          path: imgPath, error: err instanceof Error ? err.message : String(err),
        });
        return [];
      }
    }
    case 'toc': {
      const title = block.toc_title ?? 'Table of Contents';
      const range = block.toc_heading_levels ?? '1-3';
      return [
        new docx.Paragraph({
          heading: docx.HeadingLevel.HEADING_1,
          children: [new docx.TextRun({ text: title, bold: true, font: ctx.defaultFont })],
        }),
        new docx.TableOfContents(title, { hyperlink: true, headingStyleRange: range }),
      ];
    }
    default:
      return [];
  }
}

export async function generateWordBuffer(blocks: ContentBlock[], options: WordDocOptions = {}): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const docx: any = await import('docx');

  const pageKey = options.page_size ?? 'letter';
  const pageDxa = PAGE_SIZES_DXA[pageKey] ?? PAGE_SIZES_DXA.letter;
  const marginIn = options.margin_in ?? 1;
  const marginDxa = Math.round(marginIn * 1440);
  const defaultFont = options.default_font ?? 'Arial';
  const defaultSizePt = options.default_font_size_pt ?? 12;
  const defaultSizeHalfPt = Math.round(defaultSizePt * 2);
  const orientation = options.orientation ?? 'portrait';
  const contentDxa = orientation === 'landscape'
    ? contentWidthDxa(pageDxa.height, marginIn) // landscape: use long edge as content width
    : contentWidthDxa(pageDxa.width, marginIn);

  const smartQuotes = options.smart_quotes ?? false;
  const revisionAuthor = options.revision_author ?? 'Claude';
  const renderCtx = { contentWidthDxa: contentDxa, defaultFont, defaultSizeHalfPt, smartQuotes, revisionAuthor };

  // Render top-level body content.
  const children: unknown[] = [];
  for (const block of blocks) {
    for (const node of renderBlock(docx, block, renderCtx)) children.push(node);
  }

  // Render header / footer if supplied. Each becomes its own
  // Paragraph/Table list. We render via the same renderBlock helper so
  // every supported block type works inside headers and footers too.
  const headerContent = options.header
    ? options.header.flatMap((b) => renderBlock(docx, b, renderCtx))
    : [];
  const footerContent = options.footer
    ? options.footer.flatMap((b) => renderBlock(docx, b, renderCtx))
    : [];
  if (options.footer_includes_page_number) {
    footerContent.push(new docx.Paragraph({
      alignment: docx.AlignmentType.CENTER,
      children: [
        new docx.TextRun({ text: 'Page ', font: defaultFont, size: defaultSizeHalfPt }),
        new docx.TextRun({ children: [docx.PageNumber.CURRENT], font: defaultFont, size: defaultSizeHalfPt }),
        new docx.TextRun({ text: ' of ', font: defaultFont, size: defaultSizeHalfPt }),
        new docx.TextRun({ children: [docx.PageNumber.TOTAL_PAGES], font: defaultFont, size: defaultSizeHalfPt }),
      ],
    }));
  }

  // Footnotes: docx-js expects them keyed by id.
  const footnotes: Record<string, unknown> | undefined = options.footnotes
    ? Object.fromEntries(
      Object.entries(options.footnotes).map(([id, text]) => [
        id,
        { children: [new docx.Paragraph({ children: [new docx.TextRun({ text, font: defaultFont, size: defaultSizeHalfPt })] })] },
      ]),
    )
    : undefined;

  // Multi-column section configuration.
  const columnsCfg = options.columns
    ? {
      count: options.columns.count,
      space: options.columns.space_dxa ?? 720,
      equalWidth: options.columns.equal_width ?? true,
      separate: options.columns.separate ?? false,
    }
    : undefined;

  // Section page setup. Landscape: docx-js swaps width/height
  // internally, so pass portrait dimensions and set orientation.
  const pageSize = {
    width: pageDxa.width,
    height: pageDxa.height,
    orientation: orientation === 'landscape' ? docx.PageOrientation.LANDSCAPE : docx.PageOrientation.PORTRAIT,
  };

  const sectionProps: Record<string, unknown> = {
    page: {
      size: pageSize,
      margin: { top: marginDxa, right: marginDxa, bottom: marginDxa, left: marginDxa },
    },
  };
  if (columnsCfg) sectionProps.column = columnsCfg;

  const section: Record<string, unknown> = { properties: sectionProps, children };
  if (headerContent.length > 0) {
    section.headers = { default: new docx.Header({ children: headerContent }) };
  }
  if (footerContent.length > 0) {
    section.footers = { default: new docx.Footer({ children: footerContent }) };
  }

  const docConfig: Record<string, unknown> = {
    styles: buildStylesConfig(docx, defaultFont, defaultSizeHalfPt),
    numbering: buildNumberingConfig(docx),
    sections: [section],
  };
  if (footnotes) docConfig.footnotes = footnotes;

  const doc = new docx.Document(docConfig);
  return Buffer.from(await docx.Packer.toBuffer(doc));
}

/**
 * Body-inner XML for a list of content blocks: generateWordBuffer builds a temporary document and its
 * inner body is extracted, so every block type works for inserts and appends without reimplementing OOXML.
 */
export async function blocksToBodyInnerXml(blocks: ContentBlock[]): Promise<string> {
  const buf = await generateWordBuffer(blocks);
  const zip = await JSZip.loadAsync(buf);
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('Generated docx is missing word/document.xml');
  const xml = await docFile.async('string');
  const { bodyInner } = splitDocumentXml(xml);
  return bodyInner;
}
