// The server starts without the archive and office libraries; each loads when a file first needs it.

import fs from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const loaded = vi.hoisted(() => new Set<string>());
const counted = vi.hoisted(() => (name: string) => async (original: () => Promise<unknown>) => {
  loaded.add(name);
  return (await original()) as Record<string, unknown>;
});

vi.mock('@pdf-lib/fontkit', counted('@pdf-lib/fontkit'));
vi.mock('archiver', counted('archiver'));
vi.mock('mammoth', counted('mammoth'));
vi.mock('unzipper', counted('unzipper'));
vi.mock('xlsx', counted('xlsx'));

it('loads none of them at start, and the spreadsheet reader when a sheet is opened', async () => {
  await import('../server.js');
  expect([...loaded]).toEqual([]);

  const { renderOfficeToHtml } = await import('../../services/office-render.js');
  const sheet = path.join(process.env.DOJO_HOME as string, 'stock.csv');
  fs.writeFileSync(sheet, 'item,count\nrice,3\n');

  expect(await renderOfficeToHtml(sheet)).toContain('rice');
  expect([...loaded]).toEqual(['xlsx']);
}, 120_000);
