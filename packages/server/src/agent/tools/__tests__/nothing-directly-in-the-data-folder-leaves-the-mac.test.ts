// A file directly in the Dojo's data folder never leaves the Mac, whatever it is called, while the main agent
// still reads it on the Mac.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('data-folder-names', {
  '.dojo/data/dojo.sqlite': 'SQLite format 3 COPY', '.dojo/data/notes.txt': 'a copy under a harmless name',
  '.dojo/data/canvas-shots/shot.png': 'PICTURE',
});
const data = path.join(home, '.dojo', 'data');

const published = (dir = path.join(home, '.dojo', 'out')): string[] =>
  !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? published(path.join(dir, e.name)) : [e.name]);

describe('nothing directly in the data folder leaves the Mac', () => {
  it('a share of the data folder carries neither file', async () => {
    await text(MAIN, 'share_publicly', { source_path: data });
    expect(published().filter((n) => n === 'dojo.sqlite' || n === 'notes.txt')).toEqual([]);
  });
  it('a folder inside the data folder is shared with its files', async () => {
    await text(MAIN, 'share_publicly', { source_path: path.join(data, 'canvas-shots') });
    expect(published()).toContain('shot.png');
  });
  it('a share of the Dojo folder carries that picture and no file directly in the data folder', async () => {
    fs.rmSync(path.join(home, '.dojo', 'out'), { recursive: true, force: true });
    await text(MAIN, 'share_publicly', { source_path: path.join(home, '.dojo') });
    const names = published();
    expect(names).toContain('shot.png');
    expect(names.filter((n) => n === 'dojo.sqlite' || n === 'notes.txt')).toEqual([]);
  });
  it.each(['share_publicly', 'share_file'])('%s naming the copy is refused', async (tool) => {
    const args = tool === 'share_file' ? { path: path.join(data, 'dojo.sqlite') } : { source_path: path.join(data, 'dojo.sqlite') };
    expect(await text(MAIN, tool, args)).toMatch(/BLOCKED|refused/);
  });
  it('a link in the data folder pointing at itself is refused cleanly', async () => {
    const loop = path.join(data, 'loop');
    fs.symlinkSync(loop, loop);
    expect(await text(MAIN, 'share_file', { path: loop })).toMatch(/BLOCKED|refused/);
  });
  it('the main agent still reads the file on the Mac', async () => {
    expect(await text(MAIN, 'file_read', { path: path.join(data, 'notes.txt') })).toContain('a copy under a harmless name');
  });
});
