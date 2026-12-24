// pdf_rotate_pages turns a page from the angle it already has, as a sideways scan needs.
import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, degrees } from 'pdf-lib';
import { pdf, uploads } from './pdf-call.js';

it('a page already at 90 turned by 90 stands at 180, and one at 270 comes round to 0', async () => {
  const source = path.join(uploads(), 'scan.pdf');
  const doc = await PDFDocument.create();
  doc.addPage().setRotation(degrees(90));
  doc.addPage().setRotation(degrees(270));
  fs.writeFileSync(source, await doc.save());

  await pdf('pdf_rotate_pages', {
    path: source, rotations: [{ page: 1, degrees: 90 }, { page: 2, degrees: 90 }], output_filename: 'turned',
  });

  const turned = await PDFDocument.load(fs.readFileSync(path.join(uploads(), 'turned.pdf')));
  expect(turned.getPages().map((p) => p.getRotation().angle)).toEqual([180, 0]);
});
