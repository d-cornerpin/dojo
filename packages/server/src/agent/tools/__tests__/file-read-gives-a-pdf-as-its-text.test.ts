// file_read on a PDF answers with the words in it, so every model gets them.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('pdf-read');

describe('file_read on a PDF', () => {
  it('returns the text of the pages, not a note that a PDF was loaded', async () => {
    const doc = await PDFDocument.create();
    doc.addPage().drawText('the meeting moved to Tuesday');
    const file = path.join(home, 'minutes.pdf');
    fs.writeFileSync(file, await doc.save());
    const out = await text(MAIN, 'file_read', { path: file });
    expect(out).toContain('[PDF text: 1 page');
    expect(out).toContain('the meeting moved to Tuesday');
  });
});
