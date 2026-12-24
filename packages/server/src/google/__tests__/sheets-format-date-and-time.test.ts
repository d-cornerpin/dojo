// sheets_format takes DATETIME; the Sheets API names that number type DATE_TIME.
import { describe, it, expect, vi } from 'vitest';

const googleWrite = vi.fn(async (..._a: unknown[]) => ({ ok: true, data: {} }));
vi.mock('../client.js', () => ({
  googleRead: async () => ({ ok: true, data: { sheets: [{ properties: { sheetId: 0, title: 'Sheet1' } }] } }),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct', email: 'agent@example.com' } }),
}));

const { executeGoogleWriteTool } = await import('../tools-write.js');

describe('sheets_format with a date-and-time format', () => {
  it('sends the type the Sheets API knows', async () => {
    const out = await executeGoogleWriteTool('sheets_format', { spreadsheet_id: 's1', range: 'Sheet1!A1:A9', number_format: 'DATETIME' }, 'agent-1', 'Agent');
    expect(out).toMatch(/^Formatted range/);
    expect(JSON.stringify(googleWrite.mock.calls[0][2])).toContain('"numberFormat":{"type":"DATE_TIME"');
  });
});
