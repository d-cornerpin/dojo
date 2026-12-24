// A list line is wrapped for the width it is drawn in, so none runs into the right margin.
import { it, expect } from 'vitest';
import path from 'node:path';
import { pdf, uploads, words } from './pdf-call.js';

it('no line of a long list passes the right margin', async () => {
  const item = Array.from({ length: 400 }, () => 'i').join(' ');
  await pdf('pdf_create', { filename: 'list', content: [{ type: 'bullet_list', items: [item] }] });

  const ends = (await words(path.join(uploads(), 'list.pdf'))).map((w) => w.x + w.width);

  expect(Math.max(...ends)).toBeLessThanOrEqual(612 - 72 + 0.01);
});
