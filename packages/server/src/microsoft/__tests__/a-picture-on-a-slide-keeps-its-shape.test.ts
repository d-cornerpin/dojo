// A picture twice as wide as tall, put into a square box, is fitted or cropped, never stretched.
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { generatePptxBuffer } from '../office-pptx.js';

/** A PNG header for a 200 by 100 picture: the size is all the layout reads. */
const wide = Buffer.alloc(33);
wide.write('89504e470d0a1a0a0000000d49484452', 0, 'hex');
wide.writeUInt32BE(200, 16);
wide.writeUInt32BE(100, 20);

async function crop(sizing: 'contain' | 'cover'): Promise<string> {
  const zip = await JSZip.loadAsync(await generatePptxBuffer([{
    elements: [{ type: 'image', data: wide.toString('base64'), x: 1, y: 1, w: 4, h: 4, sizing }],
  }]));
  return /<a:srcRect [^>]*\/>/.exec(await zip.file('ppt/slides/slide1.xml')!.async('string'))![0];
}

describe('a picture on a slide', () => {
  it('contain leaves room above and below', async () => {
    expect(await crop('contain')).toBe('<a:srcRect l="0" r="0" t="-50000" b="-50000"/>');
  });
  it('cover cuts the two sides', async () => {
    expect(await crop('cover')).toBe('<a:srcRect l="25000" r="25000" t="0" b="0"/>');
  });
  it('what is not a picture is named', async () => {
    const data = Buffer.from('a web page').toString('base64');
    await expect(generatePptxBuffer([{ elements: [{ type: 'image', data, x: 1, y: 1, w: 4, h: 4, sizing: 'contain' }] }]))
      .rejects.toThrow('the picture given as data is not an image that can be read');
  });
});
