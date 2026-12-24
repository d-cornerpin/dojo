// Google refuses to delete an empty range, so text is deleted only where a shape or cell has some.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const googleRead = vi.fn();
const googleWrite = vi.fn();
vi.mock('../client.js', () => ({
  googleRead: (...a: unknown[]) => googleRead(...a),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'agent@example.com' } }),
}));

const { executeGoogleSlidesTool } = await import('../tools-slides.js');

const run = (name: string, args: Record<string, unknown>) =>
  executeGoogleSlidesTool(name, { presentation_id: 'p1', ...args }, 'agent-1', 'Agent');
/** Every Slides request sent, in order. */
const sent = () => googleWrite.mock.calls.flatMap(c => (c[2] as { requests?: Array<Record<string, unknown>> } | undefined)?.requests ?? []);
beforeEach(() => {
  googleRead.mockReset();
  googleWrite.mockReset().mockResolvedValue({ ok: true, data: { replies: [] } });
});

const written = { textElements: [{ paragraphMarker: {} }, { textRun: { content: 'old\n' } }] };
const deck = {
  slides: [{ objectId: 's1', pageElements: [
    { objectId: 'empty', shape: {} },
    { objectId: 'group', elementGroup: { children: [{ objectId: 'full', shape: { text: written } }] } },
    { objectId: 'tbl', table: { tableRows: [{ tableCells: [{ location: {} }, { location: { columnIndex: 1 }, text: written }] }] } },
  ] }],
};
const kinds = () => sent().map(r => Object.keys(r)[0]).filter(k => k === 'deleteText' || k === 'insertText');

beforeEach(() => { googleRead.mockResolvedValue({ ok: true, data: deck }); });

describe('replacing text', () => {
  it('an empty shape only gets the new text', async () => {
    await run('slides_update_text', { element_id: 'empty', text: 'new' });
    expect(kinds()).toEqual(['insertText']);
  });

  it('a written shape inside a group is cleared first', async () => {
    await run('slides_update_text', { element_id: 'full', text: 'new' });
    expect(kinds()).toEqual(['deleteText', 'insertText']);
  });

  it('a table is cleared cell by cell, only where a cell has text', async () => {
    await run('slides_populate_table', { table_id: 'tbl', data: [['a', 'b']] });
    expect(kinds()).toEqual(['insertText', 'deleteText', 'insertText']);
  });
});
