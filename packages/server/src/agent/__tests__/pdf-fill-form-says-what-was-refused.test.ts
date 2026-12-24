// pdf_fill_form tells a missing field from a refused value, and writes no file when it filled nothing.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { pdf, uploads } from './pdf-call.js';

let source: string;
beforeAll(async () => {
  source = path.join(uploads(), 'choice.pdf');
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  const radio = doc.getForm().createRadioGroup('size');
  radio.addOptionToPage('small', page);
  doc.getForm().createTextField('who').addToPage(page);
  fs.writeFileSync(source, await doc.save());
});

describe('pdf_fill_form', () => {
  it('nothing filled: an error naming both kinds, and no file', async () => {
    const reply = await pdf('pdf_fill_form', { path: source, values: { size: 'huge', nope: 'x' }, output_filename: 'none' });
    expect(reply).toMatch(/^Error: no field was filled/);
    expect(reply).toContain('Unmatched keys: nope.');
    expect(reply).toContain('Refused: size (');
    expect(fs.existsSync(path.join(uploads(), 'none.pdf'))).toBe(false);
  });

  it('something filled: the file is written and the refused value is named', async () => {
    const reply = await pdf('pdf_fill_form', { path: source, values: { size: 'huge', who: 'Sam' }, output_filename: 'some' });
    expect(reply).toContain('Filled 1 field(s)');
    expect(reply).toContain('Refused: size (');
    expect(reply).not.toContain('Unmatched');
  });
});
