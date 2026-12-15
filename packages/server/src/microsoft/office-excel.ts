// Excel generation uses ExcelJS, which opens the full styling surface (formulas, number formats, colors,
// comments, column widths) without native dependencies. Rows of plain strings still work; anywhere a cell
// can be a string it can instead be a CellSpec object.

/** One cell in a sheet. Plain primitives are rendered as values; objects unlock styling. */
type ExcelCellInput = string | number | boolean | null | undefined | ExcelCellSpec;

interface ExcelCellFont {
  name?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Hex without leading '#', e.g. '2E75B6'. */
  color?: string;
}

interface ExcelCellSpec {
  /** Literal value. Numbers stay numeric; strings stay text; booleans stay boolean. */
  value?: string | number | boolean | null;
  /** Excel formula. Leading '=' is optional; the renderer adds it if missing. */
  formula?: string;
  /** Excel number format string. Examples: "$#,##0.00", "0.0%", "yyyy-mm-dd", "[Red](#,##0)". */
  number_format?: string;
  font?: ExcelCellFont;
  /** Cell background fill as hex. */
  fill_hex?: string;
  align?: 'left' | 'center' | 'right' | 'justified';
  v_align?: 'top' | 'middle' | 'bottom';
  /** Add a thin black border on the named side(s). */
  border?: 'all' | 'top' | 'bottom' | 'left' | 'right' | 'none';
  /** Wrap long text. Default false. */
  wrap_text?: boolean;
  /** Cell comment (note). Useful for documenting assumptions on hardcoded inputs. */
  comment?: string;
  /** External hyperlink URL. */
  hyperlink?: string;
}

export interface ExcelSheetSpec {
  name: string;
  rows: ExcelCellInput[][];
  /** Per-column widths in character units (Excel's native unit). null/omitted = auto. */
  column_widths?: Array<number | null>;
  /** Number of rows from the top to freeze (e.g. 1 to freeze the header row). */
  freeze_rows?: number;
  /** Number of columns from the left to freeze. */
  freeze_cols?: number;
  /** Apply bold + light-blue fill to the first row automatically. Default true. */
  default_header_row?: boolean;
  /** Sheet zoom level (e.g. 100, 125, 150). */
  zoom_pct?: number;
  /** When true, the sheet is created as hidden (still in the workbook, hidden in the UI). */
  hidden?: boolean;
}

/** Resolve an ExcelCellInput into the value and style pieces ExcelJS expects. */
function applyExcelCell(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cell: any,
  input: ExcelCellInput,
  headerDefault: boolean,
): void {
  // Primitive path: plain string/number/boolean → just set value.
  if (input === undefined || input === null) {
    if (headerDefault) {
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD5E8F0' } };
    }
    return;
  }
  if (typeof input !== 'object') {
    cell.value = input;
    if (headerDefault) {
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD5E8F0' } };
    }
    return;
  }

  const spec = input as ExcelCellSpec;
  if (spec.formula) {
    // ExcelJS expects `formula` without the leading '='. Strip if the
    // agent passes it the natural Excel way.
    cell.value = { formula: spec.formula.replace(/^=/, ''), result: undefined };
  } else if (spec.value !== undefined) {
    cell.value = spec.value;
  }
  if (spec.hyperlink) {
    cell.value = { text: typeof spec.value === 'string' ? spec.value : (spec.hyperlink), hyperlink: spec.hyperlink };
  }
  if (spec.number_format) cell.numFmt = spec.number_format;

  const fontMerge: Record<string, unknown> = {};
  if (headerDefault) fontMerge.bold = true;
  if (spec.font) {
    if (spec.font.name) fontMerge.name = spec.font.name;
    if (spec.font.size) fontMerge.size = spec.font.size;
    if (spec.font.bold !== undefined) fontMerge.bold = spec.font.bold;
    if (spec.font.italic !== undefined) fontMerge.italic = spec.font.italic;
    if (spec.font.underline !== undefined) fontMerge.underline = spec.font.underline;
    if (spec.font.color) fontMerge.color = { argb: 'FF' + spec.font.color.replace(/^#/, '').toUpperCase() };
  }
  if (Object.keys(fontMerge).length > 0) cell.font = fontMerge;

  const fillHex = spec.fill_hex ?? (headerDefault ? 'D5E8F0' : undefined);
  if (fillHex) {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF' + fillHex.replace(/^#/, '').toUpperCase() },
    };
  }

  if (spec.align || spec.v_align || spec.wrap_text) {
    cell.alignment = {
      horizontal: spec.align,
      vertical: spec.v_align,
      wrapText: spec.wrap_text ?? false,
    };
  }

  if (spec.border && spec.border !== 'none') {
    const line = { style: 'thin', color: { argb: 'FF000000' } };
    const borders: Record<string, unknown> = {};
    if (spec.border === 'all') Object.assign(borders, { top: line, bottom: line, left: line, right: line });
    else borders[spec.border] = line;
    cell.border = borders;
  }

  if (spec.comment) {
    cell.note = { texts: [{ text: spec.comment }] };
  }
}

export async function generateExcelBuffer(sheets: ExcelSheetSpec[]): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ExcelJSMod: any = await import('exceljs');
  const ExcelJS = ExcelJSMod.default ?? ExcelJSMod;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'DOJO';
  wb.created = new Date();

  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name, {
      properties: { defaultRowHeight: 15 },
      state: sheet.hidden ? 'hidden' : 'visible',
      views: [{
        zoomScale: sheet.zoom_pct,
        state: 'frozen',
        xSplit: sheet.freeze_cols ?? 0,
        ySplit: sheet.freeze_rows ?? (sheet.default_header_row !== false && sheet.rows.length > 0 ? 1 : 0),
      }],
    });

    // Apply column widths up front. ExcelJS sets these per-column via
    // worksheet.columns or worksheet.getColumn(idx).width.
    if (sheet.column_widths) {
      sheet.column_widths.forEach((w, i) => {
        if (w !== null && w !== undefined) ws.getColumn(i + 1).width = w;
      });
    }

    // Default-header-row sentinel: when true (the default), the first
    // row's cells get bold + light-blue fill unless the cell spec
    // overrides those properties explicitly.
    const headerRow = sheet.default_header_row !== false;

    sheet.rows.forEach((row, rIdx) => {
      const wsRow = ws.getRow(rIdx + 1);
      row.forEach((cellInput, cIdx) => {
        const cell = wsRow.getCell(cIdx + 1);
        applyExcelCell(cell, cellInput, headerRow && rIdx === 0);
      });
      wsRow.commit();
    });
  }

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}
