// A PDF or Office file made under a name already in the uploads folder gets the next free name; the earlier file stays as it was.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { text } = await scratchDojo('made-twice');
const pathIn = (answer: string, ext: string): string => new RegExp(`(/\\S+\\.${ext})`).exec(answer)?.[1] ?? '';
const content = [{ type: 'paragraph', text: 'Words.' }];

describe('a file made under a name that is taken', () => {
  it('a PDF merged into the name of one of its parts leaves that part alone', async () => {
    const first = pathIn(await text(MAIN, 'pdf_create', { filename: 'report', content }), 'pdf');
    const before = fs.readFileSync(first);
    const merged = pathIn(await text(MAIN, 'pdf_merge', { input_paths: [first, first], output_filename: 'report.pdf' }), 'pdf');
    expect(path.basename(merged)).toBe('report-2.pdf');
    expect(fs.existsSync(merged)).toBe(true);
    expect(fs.readFileSync(first).equals(before)).toBe(true);
  });

  it('a Word document whose cleaned name is taken gets the next one', async () => {
    const first = pathIn(await text(MAIN, 'office_create_word_document', { filename: 'Sales Q1.docx', content }), 'docx');
    const second = pathIn(await text(MAIN, 'office_create_word_document', { filename: 'Sales_Q1.docx', content }), 'docx');
    expect([first, second].map((p) => path.basename(p))).toEqual(['Sales_Q1.docx', 'Sales_Q1-2.docx']);
    expect(fs.existsSync(first) && fs.existsSync(second)).toBe(true);
  });
});
