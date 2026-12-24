// pdf_reorder_pages refuses a list that names one page twice and leaves another out.
import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { pdf, uploads } from './pdf-call.js';

it('[1, 1, 3] of a three-page file is refused and nothing is written', async () => {
  const source = path.join(uploads(), 'three.pdf');
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage();
  fs.writeFileSync(source, await doc.save());

  const reply = await pdf('pdf_reorder_pages', { path: source, new_order: [1, 1, 3], output_filename: 'reordered' });

  expect(reply).toContain('all 3 pages exactly once');
  expect(fs.existsSync(path.join(uploads(), 'reordered.pdf'))).toBe(false);
});
