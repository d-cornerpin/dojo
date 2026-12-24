// A change to a workbook on this Mac keeps the file as it was, and appended rows land under the table's own columns.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const { home, text } = await scratchDojo('workbook-kept', {});
const { keptRoot } = await import('../../agent/effects/kept-versions.js');

const kept = (): number => fs.existsSync(keptRoot())
  ? fs.readdirSync(keptRoot(), { recursive: true }).filter((f) => String(f).endsWith('.xlsx')).length : 0;

describe('a workbook on this Mac', () => {
  it('keeps what it was before a change, and takes new rows under its columns', async () => {
    const file = path.join(home, 'book.xlsx');
    const made = new ExcelJS.Workbook();
    made.addWorksheet('Sheet1').getCell('C3').value = 'Item';
    await made.xlsx.writeFile(file);

    expect(await text(MAIN, 'office_append_spreadsheet_rows', { path: file, rows: [['Pens']] })).toContain('Appended 1 row');
    expect(kept()).toBe(1);
    const after = new ExcelJS.Workbook();
    await after.xlsx.readFile(file);
    expect(after.worksheets[0].getCell('C4').value).toBe('Pens');
    expect(after.worksheets[0].getCell('A4').value).toBeNull();
  });
});
