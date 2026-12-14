// With no Microsoft account connected, a spreadsheet and a deck are built and saved on this Mac, and the result names the file.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const { text } = await scratchDojo('spreadsheet-and-deck', {});

const savedFile = (result: string, ext: string): string => {
  expect(result).toContain('created locally at');
  const file = new RegExp(`created locally at (\\S+\\.${ext})`).exec(result)?.[1] ?? '';
  expect(file).not.toBe('');
  expect(fs.statSync(file).size).toBeGreaterThan(0);
  return file;
};

describe('a spreadsheet and a deck are made on this Mac without an account', () => {
  it('a spreadsheet of one sheet is saved as an .xlsx file', async () => {
    const out = await text(MAIN, 'office_create_spreadsheet', {
      filename: 'Budget.xlsx', sheets: [{ name: 'Sheet1', rows: [['Item', 'Cost'], ['Pens', 4]] }],
    });
    savedFile(out, 'xlsx');
  });

  it('a deck of one slide is saved as a .pptx file', async () => {
    const out = await text(MAIN, 'office_create_presentation', {
      filename: 'Pitch.pptx', slides: [{ layout: 'title', title: 'Hello' }],
    });
    savedFile(out, 'pptx');
  });
});
