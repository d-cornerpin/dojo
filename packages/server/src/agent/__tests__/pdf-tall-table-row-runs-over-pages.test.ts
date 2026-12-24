// A table row taller than a page goes on over the next pages; no line of it is drawn off the page.
import { it, expect } from 'vitest';
import path from 'node:path';
import { pdf, uploads, words } from './pdf-call.js';

it('every line of a 100-line cell is on a page, above its bottom edge', async () => {
  const lines = Array.from({ length: 100 }, (_, i) => `line${i + 1}`);
  await pdf('pdf_create', { filename: 'tall', content: [{ type: 'table', rows: [['head'], [lines.join('\n')]] }] });

  const drawn = (await words(path.join(uploads(), 'tall.pdf'))).filter((w) => w.str.startsWith('line'));

  expect(drawn.map((w) => w.str)).toEqual(lines);
  expect(Math.min(...drawn.map((w) => w.y))).toBeGreaterThanOrEqual(72);
  expect(new Set(drawn.map((w) => w.page)).size).toBeGreaterThan(1);
});
