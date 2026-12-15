// A sheet in a shared SharePoint library is edited in place: the Excel tools reach the item on the drive
// the call names (`drive_id`), not only the caller's own OneDrive.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../auth.js', () => ({
  getValidAccessTokenForAccount: vi.fn(async (id: string) => `token-for-${id}`),
}));
vi.mock('../accounts.js', () => ({
  listMicrosoftAccounts: () => [
    { id: 'agent-acct', kind: 'agent', email: 'agent@example.com', connected: true },
  ],
}));
vi.mock('../activity-log.js', () => ({ logMicrosoftActivity: vi.fn() }));
vi.mock('../graph-fetch.js', () => ({
  GRAPH_BASE: 'https://graph.test/v1.0',
  graphFetch: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' })),
}));

import { graphFetch } from '../graph-fetch.js';
import { executeOfficeTool } from '../tools-office.js';

const urlsUsed = (): string[] => vi.mocked(graphFetch).mock.calls.map((c) => String(c[1]));

beforeEach(() => {
  vi.mocked(graphFetch).mockClear();
});

describe('an excel sheet in a shared library is edited in place', () => {
  it('add_sheet posts to the library the call names', async () => {
    const out = await executeOfficeTool('office_add_sheet', { file_id: 'f1', drive_id: 'lib-1', sheet_name: 'Q3' }, 'agent-main', 'Main');
    expect(out).toContain('Added worksheet');
    expect(urlsUsed()).toContain('https://graph.test/v1.0/drives/lib-1/items/f1/workbook/worksheets/add');
  });

  it('write_spreadsheet_range patches under the library the call names', async () => {
    const out = await executeOfficeTool('office_write_spreadsheet_range', { file_id: 'f1', drive_id: 'lib-1', sheet_name: 'Sheet1', range: 'A1', values: [['x']] }, 'agent-main', 'Main');
    expect(out).toContain('Wrote');
    expect(urlsUsed().some((u) => u.startsWith('https://graph.test/v1.0/drives/lib-1/items/f1/workbook/'))).toBe(true);
  });
});
