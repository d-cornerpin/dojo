// sheets_read numbers each row as the sheet does, so a later write by row number hits the same row.

import { describe, it, expect, vi } from 'vitest';

let answered = '';
vi.mock('../client.js', () => ({ googleRead: async () => ({ ok: true, data: { range: answered, values: [['a'], ['b']] } }) }));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct', email: 'agent@example.com' }, labelAccount: false }),
}));

const { executeGoogleReadTool } = await import('../tools-read.js');
const read = () => executeGoogleReadTool('sheets_read', { spreadsheet_id: 's1', range: 'x' }, 'agent-1', 'Agent');

describe('sheets_read row numbers', () => {
  it.each([
    ["'Q1 2026'!A5:D6", 'Row 5: a', 'Row 6: b'],
    ['Data2026!A:D', 'Row 1: a', 'Row 2: b'],
  ])('a range answered as %s starts at its own row', async (range, first, second) => {
    answered = range;
    const out = await read();
    expect(out).toContain(first);
    expect(out).toContain(second);
  });
});
