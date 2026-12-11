// The copies of the database the Dojo itself sets aside beside ~/.dojo (an import's old folder, the uninstall
// backup) never leave the Mac, while the main agent still reads its own old files on the Mac.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('set-aside', {
  '.dojo-backup-1765400000000/data/dojo.db': 'SQLite format 3 IMPORT COPY',
  '.dojo-backup-1765400000000/data/backups/dojo-pre.db': 'SQLite format 3 IMPORT BACKUP',
  '.dojo-backup-1765400000000/notes.txt': 'old notes',
  'dojo-backup-20261210-101500/dojo.db': 'SQLite format 3 UNINSTALL COPY',
  'pictures/a.txt': 'some text',
});
const IMPORT_COPY = path.join(home, '.dojo-backup-1765400000000', 'data', 'dojo.db');
const UNINSTALL_COPY = path.join(home, 'dojo-backup-20261210-101500', 'dojo.db');

const published = (dir = path.join(home, '.dojo', 'out')): string[] =>
  !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? published(path.join(dir, e.name)) : [fs.readFileSync(path.join(dir, e.name)).subarray(0, 15).toString()]);

describe('a database copy the Dojo set aside never leaves the Mac', () => {
  it.each([
    ['the import copy', MAIN, IMPORT_COPY], ['the uninstall copy', MAIN, UNINSTALL_COPY], ['the import copy, for a helper', HELPER, IMPORT_COPY],
  ])('share_file and share_publicly of %s are refused', async (_what, agent, file) => {
    expect(await text(agent, 'share_file', { path: file })).toMatch(/BLOCKED|refused/);
    expect(await text(agent, 'share_publicly', { source_path: file })).toMatch(/BLOCKED|refused/);
  });
  it('a share of the home folder carries neither copy', async () => {
    await text(MAIN, 'share_publicly', { source_path: home });
    expect(published()).toContain('some text');
    expect(published().filter((body) => body === 'SQLite format 3')).toEqual([]);
  });
  it('the main agent still reads a text file in the import copy', async () => {
    expect(await text(MAIN, 'file_read', { path: path.join(home, '.dojo-backup-1765400000000', 'notes.txt') })).toContain('old notes');
  });
});
