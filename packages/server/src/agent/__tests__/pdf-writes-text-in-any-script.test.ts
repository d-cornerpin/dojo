// pdf_create, pdf_watermark and pdf_fill_form write text outside Western European letters and name what no font has.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { pdf, uploads, words } from './pdf-call.js';

const NAME = 'Łukasz Ωμέγα → ✓';
const textOf = async (file: string): Promise<string> => (await words(file)).map((w) => w.str).join(' ');

describe('text in any script', () => {
  it('pdf_create writes it and names a character the font lacks', async () => {
    const reply = await pdf('pdf_create', {
      filename: 'made', header_text: NAME,
      content: [{ type: 'table', rows: [['Name'], ['Zoë 🎉 Łódź']] }],
    });
    expect(reply).toContain('Left out, the font has no such character: 🎉 (U+1F389).');
    const text = await textOf(path.join(uploads(), 'made.pdf'));
    expect(text).toContain(NAME);
    expect(text).toContain('Łódź');
  });

  it('pdf_create writes a narrow no-break space', async () => {
    await pdf('pdf_create', { filename: 'spaced', header_text: '10\u202f000', content: [{ type: 'paragraph', text: 'total' }] });
    expect(await textOf(path.join(uploads(), 'spaced.pdf'))).toContain('10 000');
  });

  it('pdf_watermark stamps it', async () => {
    const source = path.join(uploads(), 'blank.pdf');
    const doc = await PDFDocument.create();
    doc.addPage();
    fs.writeFileSync(source, await doc.save());
    const reply = await pdf('pdf_watermark', { path: source, text: NAME, output_filename: 'stamped' });
    expect(reply).toContain('Watermarked page(s) 1');
    expect(await textOf(path.join(uploads(), 'stamped.pdf'))).toContain(NAME);
  });

  it('pdf_fill_form fills it in', async () => {
    const source = path.join(uploads(), 'form.pdf');
    const doc = await PDFDocument.create();
    doc.getForm().createTextField('who').addToPage(doc.addPage());
    fs.writeFileSync(source, await doc.save());
    const reply = await pdf('pdf_fill_form', { path: source, values: { who: NAME }, flatten: true, output_filename: 'filled' });
    expect(reply).toContain('Filled 1 field(s)');
    expect(fs.existsSync(path.join(uploads(), 'filled.pdf'))).toBe(true);
  });
});
