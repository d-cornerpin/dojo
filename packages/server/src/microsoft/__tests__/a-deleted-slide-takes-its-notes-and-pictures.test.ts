// A deleted slide leaves nothing of itself in the file: its speaker notes, its own picture and the links to it go.
import { describe, it, expect, vi } from 'vitest';
import JSZip from 'jszip';
import path from 'node:path';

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

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpLuQAAAABJRU5ErkJggg==';
const picture = { type: 'image' as const, data: PIXEL, x: 1, y: 1, w: 1, h: 1 };
const parts = async () => Object.values((await JSZip.loadAsync(deck)).files).filter((f) => !f.dir);
const media = async () => (await parts()).map((f) => f.name).filter((n) => n.startsWith('ppt/media/'));

/** Every internal relationship of the saved file leads to a part that is in it. */
async function broken(): Promise<string[]> {
  const names = new Set((await parts()).map((f) => f.name));
  const out: string[] = [];
  for (const rels of (await parts()).filter((f) => f.name.endsWith('.rels'))) {
    for (const [tag] of (await rels.async('string')).matchAll(/<Relationship [^>]*>/g)) {
      const target = /Target="([^"]+)"/.exec(tag)![1];
      if (tag.includes('TargetMode="External"')) continue;
      const to = target.startsWith('/') ? target.slice(1) : path.posix.join(path.posix.dirname(path.posix.dirname(rels.name)), target);
      if (!names.has(to)) out.push(`${rels.name} -> ${target}`);
    }
  }
  return out;
}

describe('office_delete_slide', () => {
  it('drops the notes, the picture and the links of the slide, and keeps what the others use', async () => {
    deck = await generatePptxBuffer([
      { title: 'Kept', notes: 'kept-notes', elements: [picture, { type: 'text', text: [{ text: 'jump', url: 'https://example.com' }] }] },
      { title: 'Secret', notes: 'secret-notes', elements: [picture] },
    ]);
    // Slide 1 also links to slide 2, as PowerPoint writes it.
    const zip = await JSZip.loadAsync(deck);
    const edit = async (name: string, from: string, to: string) => zip.file(name, (await zip.file(name)!.async('string')).replace(from, to));
    await edit('ppt/slides/_rels/slide1.xml.rels', '</Relationships>', '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml"/></Relationships>');
    await edit('ppt/slides/slide1.xml', '</p:cSld>', '</p:cSld><a:hlinkClick r:id="rId99" action="ppaction://hlinksldjump"/>');
    deck = await zip.generateAsync({ type: 'nodebuffer' });
    const before = await media();

    expect(await executeOfficeTool('office_delete_slide', { file_id: 'f1', position: 1 }, 'agent-main', 'Main')).toContain('Deleted slide');

    const text = (await Promise.all((await parts()).map((f) => f.async('string')))).join('');
    expect(text).not.toContain('secret-notes');
    expect(text).toContain('kept-notes');
    expect(text).not.toContain('rId99');
    expect((await media()).length).toBe(before.length - 1);
    expect(await broken()).toEqual([]);
    const types = await (await JSZip.loadAsync(deck)).file('[Content_Types].xml')!.async('string');
    expect(types).not.toContain('/ppt/slides/slide2.xml');
    expect(types).not.toContain('/ppt/notesSlides/notesSlide2.xml');
  });

  it('keeps a surviving picture whose name needs escaping, and leaves no title or thumbnail of the deleted slide', async () => {
    deck = await generatePptxBuffer([
      { title: 'Kept', elements: [picture] },
      { title: 'Secret', elements: [] },
    ]);
    // Slide 1's picture gets a name with a space, escaped in its relationship, beside one with a bare percent sign.
    const zip = await JSZip.loadAsync(deck);
    const edit = async (name: string, from: string | RegExp, to: string) => zip.file(name, (await zip.file(name)!.async('string')).replace(from, to));
    const old = Object.keys(zip.files).find((n) => n.startsWith('ppt/media/') && !zip.files[n].dir)!;
    const bytes = await zip.file(old)!.async('nodebuffer');
    zip.remove(old);
    zip.file('ppt/media/my%20pic.png', bytes).file('ppt/media/100%.png', bytes).file('docProps/thumbnail.jpeg', bytes);
    await edit('ppt/slides/_rels/slide1.xml.rels', `../media/${old.slice('ppt/media/'.length)}`, '../media/my%20pic.png');
    await edit('ppt/slides/_rels/slide1.xml.rels', '</Relationships>', '<Relationship Id="rId98" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/100%.png"/></Relationships>');
    await edit('_rels/.rels', '</Relationships>', '<Relationship Id="rId97" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/></Relationships>');
    await edit('docProps/app.xml', '</Properties>', '<TitlesOfParts><lpstr>Secret</lpstr></TitlesOfParts></Properties>');
    deck = await zip.generateAsync({ type: 'nodebuffer' });

    expect(await executeOfficeTool('office_delete_slide', { file_id: 'f1', position: 1 }, 'agent-main', 'Main')).toContain('Deleted slide');

    expect((await media()).sort()).toEqual(['ppt/media/100%.png', 'ppt/media/my%20pic.png']);
    const names = (await parts()).map((f) => f.name);
    expect(names).not.toContain('docProps/thumbnail.jpeg');
    expect(await (await JSZip.loadAsync(deck)).file('docProps/app.xml')!.async('string')).not.toContain('Secret');
  });
});
