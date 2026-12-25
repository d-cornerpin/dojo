// Two edits of the same workbook at the same moment (two agents) run one after the other, so both are in the file.
import { describe, it, expect, vi } from 'vitest';
import * as path from 'node:path';
import ExcelJS from 'exceljs';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('two-edits', {});

describe('two writes to one workbook at once', () => {
  it('both cells are there afterwards', async () => {
    const file = path.join(home, 'book.xlsx');
    const book = new ExcelJS.Workbook();
    book.addWorksheet('Sheet1');
    await book.xlsx.writeFile(file);
    const write = (range: string, value: string) => text(MAIN, 'office_write_spreadsheet_range', { path: file, range, values: [[value]] });
    await Promise.all([write('A1', 'first'), write('B1', 'second')]);
    const saved = new ExcelJS.Workbook();
    await saved.xlsx.readFile(file);
    const sheet = saved.getWorksheet('Sheet1')!;
    expect([sheet.getCell('A1').value, sheet.getCell('B1').value]).toEqual(['first', 'second']);
  });
});
