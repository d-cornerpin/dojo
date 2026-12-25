// A slide added to a deck on OneDrive leaves a slide list PowerPoint can read, and the outline names each
// slide by its title, or by its first line when it has no title box.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import JSZip from 'jszip';

vi.mock('../auth.js', () => ({ getValidAccessTokenForAccount: vi.fn(async () => 'token') }));
vi.mock('../accounts.js', () => ({ listMicrosoftAccounts: () => [{ id: 'a', kind: 'agent', email: 'agent@example.com', connected: true }] }));
vi.mock('../activity-log.js', () => ({ logMicrosoftActivity: vi.fn() }));
vi.mock('../graph-fetch.js', () => ({ GRAPH_BASE: 'https://graph.test/v1.0', graphFetch: vi.fn(async () => ({ ok: true, json: async () => ({ name: 'deck.pptx' }) })) }));
let deck: Buffer;
vi.mock('../onedrive-chunk.js', () => ({
  downloadDriveFile: vi.fn(async () => ({ ok: true, bytes: deck })),
  uploadDriveFile: vi.fn(async (_a, _t, _d, _f, name: string, bytes: Buffer) => { deck = bytes; return { ok: true, item: { id: 'f1', name, webUrl: '' } }; }),
}));

import { executeOfficeTool } from '../tools-office.js';
import { generatePptxBuffer } from '../office-pptx.js';

const run = (name: string, args: Record<string, unknown> = {}) => executeOfficeTool(name, { file_id: 'f1', ...args }, 'agent-main', 'Main');

describe('a slide added to a deck', () => {
  beforeEach(async () => { deck = await generatePptxBuffer([{ title: 'R&D plan', body: ['one', 'two'] }, { title: 'Second' }]); });

  it('goes where asked in one well-formed list, and every slide is named', async () => {
    for (const position of [0, 2]) expect(await run('office_insert_slide', { position, title: `Added ${position}` })).toContain('Inserted slide');

    const xml = await (await JSZip.loadAsync(deck)).file('ppt/presentation.xml')!.async('string');
    expect(xml.match(/<p:sldIdLst[\s>/]/g)).toHaveLength(1);
    expect(xml).toMatch(/<p:sldIdLst>(<p:sldId [^>]*\/>){4}<\/p:sldIdLst>/);
    const outline = await run('office_get_presentation_outline');
    expect([...outline.matchAll(/"title":"([^"]*)"/g)].map((m) => m[1])).toEqual(['Added 0', 'R&D plan', 'Added 2', 'Second']);
  });

  it("the next slice names the drive and account the call was given", async () => {
    const out = await run('office_read_presentation', { limit: 1, drive_id: 'd9', account: 'agent@example.com' });
    expect(out).toContain('office_read_presentation(file_id="f1", drive_id="d9", account="agent@example.com", offset=1)');
  });
});
