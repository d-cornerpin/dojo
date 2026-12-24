// Every line of a list is bulleted, and a run marked `break` starts its own line.
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { generatePptxBuffer, type PptxSlide } from '../office-pptx.js';

/** The first slide's paragraphs that hold text: what each says and whether it has a bullet or a number. */
async function paragraphs(slide: PptxSlide): Promise<Array<[string, boolean]>> {
  const zip = await JSZip.loadAsync(await generatePptxBuffer([slide]));
  const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  return (xml.match(/<a:p>[\s\S]*?<\/a:p>/g) ?? []).map((p): [string, boolean] => [
    [...p.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(''), /<a:bu(Char|AutoNum)/.test(p),
  ]).filter(([said]) => said);
}

const BULLETED = [['one', true], ['two', true], ['three', true]];
const list = ['one', 'two', 'three'];
const at = { x: 1, y: 1, w: 5, h: 3 };

describe('a list on a slide', () => {
  it('is bulleted on every line of a body and of each column', async () => {
    expect(await paragraphs({ body: list })).toEqual(BULLETED);
    for (const layout of ['two_column', 'comparison'] as const) {
      expect(await paragraphs({ layout, body_left: list })).toEqual(BULLETED);
      expect(await paragraphs({ layout, body_right: list })).toEqual(BULLETED);
    }
  });

  it('is bulleted or numbered on every line of a text element', async () => {
    for (const bullet of [true, 'numbered'] as const) {
      expect(await paragraphs({ elements: [{ type: 'text', text: list, bullet, ...at }] })).toEqual(BULLETED);
    }
  });

  it('breaks before the run that asks for a break', async () => {
    const out = await paragraphs({ elements: [{ type: 'text', text: [{ text: 'A' }, { text: 'B', break: true }, { text: 'C' }], ...at }] });
    expect(out.map(([said]) => said)).toEqual(['A', 'BC']);
  });
});
