// A table's column widths are relative: [30, 70] splits the page's width three to seven.
import { it, expect } from 'vitest';
import path from 'node:path';
import { pdf, uploads, words } from './pdf-call.js';

it('the second column of [30, 70] starts three tenths across, on the page', async () => {
  await pdf('pdf_create', {
    filename: 'widths', content: [{ type: 'table', column_widths_pct: [30, 70], rows: [['left', 'right']] }],
  });
  const right = (await words(path.join(uploads(), 'widths.pdf'))).find((w) => w.str === 'right')!;
  // Letter paper, 1 inch margins: 468 points of table, 6 points of padding.
  expect(right.x).toBeCloseTo(72 + 0.3 * 468 + 6, 1);
});
