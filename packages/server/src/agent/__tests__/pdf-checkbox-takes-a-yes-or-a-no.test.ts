// A checkbox is ticked by a yes and left empty by a no, in whatever words the model writes them; anything else is refused.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { pdf, uploads } from './pdf-call.js';

let source: string;
beforeAll(async () => {
  source = path.join(uploads(), 'consent.pdf');
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  doc.getForm().createCheckBox('consent').addToPage(page);
  const size = doc.getForm().createDropdown('size');
  size.setOptions(['small', 'large']);
  size.addToPage(page);
  fs.writeFileSync(source, await doc.save());
});

const ticked = async (value: unknown): Promise<boolean> => {
  const reply = await pdf('pdf_fill_form', { path: source, values: { consent: value }, output_filename: 'filled' });
  const out = /→ (\S+\.pdf)\./.exec(reply)?.[1] ?? '';
  return (await PDFDocument.load(fs.readFileSync(out))).getForm().getCheckBox('consent').isChecked();
};

describe('a checkbox on a form', () => {
  it.each([false, 'false', 'No', 'off', 0, ''])('%o leaves it empty', async (no) => expect(await ticked(no)).toBe(false));

  it.each([true, 'true', 'Yes', 'on', 1])('%o ticks it', async (yes) => expect(await ticked(yes)).toBe(true));

  it('a word that is neither is refused, and no file is written', async () => {
    const reply = await pdf('pdf_fill_form', { path: source, values: { consent: 'ask them' }, output_filename: 'refused' });
    expect(reply).toContain('Refused: consent (a checkbox takes true or false, not "ask them")');
    expect(fs.existsSync(path.join(uploads(), 'refused.pdf'))).toBe(false);
  });

  it('pdf_get_info says which field is a checkbox and what a dropdown offers', async () => {
    const info = await pdf('pdf_get_info', { path: source });
    expect(info).toMatch(/"name": "consent",\s+"type": "CheckBox"/);
    expect(info).toMatch(/"type": "Dropdown",\s+"choices": \[\s+"small",\s+"large"/);
  });
});
