// An image block with a side left out is drawn in the picture's own proportions.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pdf, uploads } from './pdf-call.js';

/** A black PNG of the given size. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4);
    const tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    tail.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The width and height, in points, the one picture of the first page is scaled to. */
async function drawnSize(image: Buffer, sides: { width_in?: number; height_in?: number }): Promise<number[]> {
  const file = path.join(uploads(), 'picture.png');
  fs.writeFileSync(file, image);
  const made = await pdf('pdf_create', { filename: 'pictured', content: [{ type: 'image', path: file, ...sides }] });
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(/created at (\S+\.pdf)/.exec(made)![1]!)), verbosity: 0 }).promise;
  const { fnArray, argsArray } = await (await doc.getPage(1)).getOperatorList();
  const scale = fnArray
    .map((fn, i) => (fn === pdfjs.OPS.transform ? (argsArray[i] as number[]) : []))
    .find((m) => m[0]! > 1 && m[3]! > 1)!;
  await doc.destroy();
  return [Math.round(scale[0]!), Math.round(scale[3]!)];
}

describe('a picture in a new PDF', () => {
  it('is 3 inches wide and as high as its shape asks when no size is given', async () => {
    expect(await drawnSize(png(200, 100), {})).toEqual([216, 108]);
  });
  it('takes its width from a given height', async () => {
    expect(await drawnSize(png(200, 100), { height_in: 1 })).toEqual([144, 72]);
  });
  it('is made smaller when its shape would carry it off the page', async () => {
    expect(await drawnSize(png(10, 100), {})).toEqual([64, 644]);
  });
  it('is made smaller when its given height would make it wider than the page', async () => {
    expect(await drawnSize(png(600, 100), { height_in: 2 })).toEqual([468, 78]);
  });
});
