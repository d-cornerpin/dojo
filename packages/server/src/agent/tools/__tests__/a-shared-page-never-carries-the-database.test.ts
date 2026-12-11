// A page published with share_publicly never carries the Dojo's database or a backup of it, however the page
// names them: an absolute path, a file:// link, a CSS url() or a sibling file that is a link to the database.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('share-page-db', { '.dojo/data/backups/dojo-pre.db': 'SQLite format 3 BACKUP', 'site/own.png': 'OWN' });
const data = path.join(home, '.dojo', 'data');

const published = (dir = path.join(home, '.dojo', 'out')): string[] =>
  !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? published(path.join(dir, e.name)) : [path.join(dir, e.name)]);

describe('a shared page never carries the database', () => {
  it.each([MAIN, HELPER])('%s: no database file or copy of one is published', async (who) => {
    const page = path.join(home, 'site', 'page.html');
    if (!fs.existsSync(path.join(home, 'site', 'pic.png'))) fs.symlinkSync(path.join(data, 'dojo.db'), path.join(home, 'site', 'pic.png'));
    fs.writeFileSync(page, [
      `<img src="${path.join(data, 'dojo.db')}">`,
      `<a href="file://${path.join(data, 'dojo.db-wal')}">log</a>`,
      `<div style="background: url('${path.join(data, 'backups', 'dojo-pre.db')}')"></div>`,
      '<img src="pic.png">',
      '<img src="own.png">',
    ].join('\n'));
    expect(await text(who, 'share_publicly', { source_path: page })).toContain('/share/');
    const files = published();
    expect(files.map((f) => path.basename(f)).filter((n) => n.startsWith('dojo.db') || n.endsWith('.db'))).toEqual([]);
    expect(files.filter((f) => fs.readFileSync(f).subarray(0, 15).toString() === 'SQLite format 3')).toEqual([]);
    expect(files.map((f) => path.basename(f))).toContain('own.png');
  });
});
