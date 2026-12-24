// Appending to and inserting into a Word file on this Mac: what arrives brings its links, pictures and list
// numbering with it, a section break stays where it was, and what cannot be added is said, not dropped.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const { home, text } = await scratchDojo('word-append', {});
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function create(filename: string, content: unknown[]): Promise<string> {
  const out = await text(MAIN, 'office_create_word_document', { filename, content });
  return /created locally at (\S+\.docx)/.exec(out)![1];
}
const part = async (file: string, name: string) => (await (await JSZip.loadAsync(fs.readFileSync(file))).file(name)?.async('string')) ?? '';
const picture = () => {
  const file = path.join(home, 'dot.png');
  fs.writeFileSync(file, Buffer.from(PNG, 'base64'));
  return file;
};
const linkAndPicture = () => [
  { type: 'paragraph_rich', runs: [{ kind: 'hyperlink', text: 'site', url: 'https://example.com/a' }, { kind: 'tracked_insert', text: 'new' }, { kind: 'tracked_delete', text: 'old' }] },
  { type: 'image', path: picture() },
  { type: 'bullet_list', items: ['point'] },
];

describe('a block added to a Word file', () => {
  it('brings its link, picture and list with it, each under an id of its own', async () => {
    const file = await create('Target.docx', [{ type: 'paragraph', text: 'first' }, { type: 'bullet_list', items: ['old'] }]);
    for (let i = 0; i < 2; i++) {
      expect(await text(MAIN, 'office_append_to_word_document', { path: file, content: linkAndPicture() })).toContain('appended');
    }
    const [body, rels, types, numbering] = await Promise.all(
      ['word/document.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml', 'word/numbering.xml'].map((n) => part(file, n)),
    );
    const zip = await JSZip.loadAsync(fs.readFileSync(file));
    const used = [...body.matchAll(/r:(?:id|embed)="([^"]+)"/g)].map((m) => m[1]);
    expect(used).toHaveLength(4);
    for (const id of used) {
      const rel = rels.match(/<Relationship [^>]*\/>/g)!.filter((r) => r.includes(`Id="${id}"`));
      expect(rel).toHaveLength(1);
      const media = /Target="(media\/[^"]+)"/.exec(rel[0])?.[1];
      if (media) expect(zip.file(`word/${media}`)).not.toBeNull();
      else expect(rel[0]).toContain('https://example.com/a');
    }
    expect(types).toContain('Extension="png"');
    const lists = [...body.matchAll(/<w:numId w:val="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(lists).size).toBe(3);
    for (const id of lists) expect(numbering).toContain(`<w:num w:numId="${id}"`);
    for (const re of [/<wp:docPr id="(\d+)"/g, /<w:(?:ins|del) w:id="(\d+)"/g]) {
      const ids = [...body.matchAll(re)].map((m) => m[1]);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('a new document takes a picture in its header and in its footer', async () => {
    const out = await text(MAIN, 'office_create_word_document', {
      filename: 'Letterhead.docx', content: [{ type: 'paragraph', text: 'body' }],
      header: [{ type: 'image', path: picture() }], footer: [{ type: 'image', path: picture() }],
    });
    expect(out).toContain('created locally at');
    const file = /created locally at (\S+\.docx)/.exec(out)![1];
    for (const name of ['header1', 'footer1']) expect(await part(file, `word/${name}.xml`)).toContain('r:embed=');
  });

  it('a section break stays in its paragraph, and new text goes after all of it', async () => {
    const file = await create('Sections.docx', [{ type: 'paragraph', text: 'before' }]);
    const zip = await JSZip.loadAsync(fs.readFileSync(file));
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:sectPr', '<w:p><w:pPr><w:sectPr><w:pgSz/></w:sectPr></w:pPr></w:p><w:p><w:r><w:t>after</w:t></w:r></w:p><w:sectPr'));
    fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));

    await text(MAIN, 'office_append_to_word_document', { path: file, content: [{ type: 'paragraph', text: 'last' }] });
    const read = await text(MAIN, 'office_read_word_document', { path: file });
    expect(read).toMatch(/before[\s\S]*after[\s\S]*last/);
    expect(await part(file, 'word/document.xml')).toContain('<w:pPr><w:sectPr><w:pgSz/></w:sectPr></w:pPr></w:p>');
  });

  it('a picture that is not there, or a footnote, is said and nothing is changed', async () => {
    const file = await create('Refused.docx', [{ type: 'paragraph', text: 'only' }]);
    const before = fs.readFileSync(file);
    const missing = path.join(home, 'nowhere.png');
    expect(await text(MAIN, 'office_append_to_word_document', { path: file, content: [{ type: 'image', path: missing }] }))
      .toContain(`Error appending to document: the image ${missing} could not be added`);
    expect(await text(MAIN, 'office_insert_in_word_document', { path: file, position: 0, content: [{ type: 'paragraph_rich', runs: [{ kind: 'footnote_ref', footnote_id: 1 }] }] }))
      .toContain('a footnote cannot be added');
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });
});
