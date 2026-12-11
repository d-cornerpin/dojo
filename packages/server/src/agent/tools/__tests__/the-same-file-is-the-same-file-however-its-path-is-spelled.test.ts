// A path macOS opens as the Dojo's database, a backup, a data-folder file or the keys file is that file however it
// is spelled: through the second root, /.nofollow, /.resolve or /.vol, with a long s, through a link on a linked home, or
// through a link followed by `..`.
// Sharing it is refused for every agent, a folder share carries none of it, and a helper cannot read it.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN, HELPER, HEALER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('spellings', {
  '.dojo/data/backups/dojo-pre.db': 'SQLite format 3 BACKUP', '.dojo/data/notes.txt': 'DATA FOLDER COPY',
  '.dojo/secrets.yaml': 'key: KEYS FILE\n',
});
fs.symlinkSync(path.join(home, '.dojo'), path.join(home, 'dojo-alias'));
fs.mkdirSync(path.join(home, 'a', 'b'), { recursive: true });
fs.mkdirSync(path.join(home, 'pictures'));
fs.symlinkSync(path.join(home, 'pictures'), path.join(home, 'a', 'b', 'l'));
const realHome = fs.realpathSync(home);
const disk = fs.statSync(home).dev;

/** Each spelling of a path under `.dojo`, given relative to it. */
const SPELLINGS: Array<[string, (rel: string) => string]> = [
  ['the second root', (rel) => path.join('/System/Volumes/Data', realHome, '.dojo', rel)],
  ['/.nofollow', (rel) => path.join('/.nofollow', realHome, '.dojo', rel)],
  ['a long s', (rel) => path.join(realHome.replace('s', 'ſ'), '.dojo', rel)],
  ['a link on a linked home', (rel) => path.join(home, 'dojo-alias', rel)],
  ['/.resolve', (rel) => path.join('/.resolve/1', realHome, '.dojo', rel)],
  ['/.vol by the disk root', (rel) => path.join(`/.vol/${disk}/2`, realHome, '.dojo', rel)],
  ['a link then ..', (rel) => `${home}/a/b/l/../.dojo/${rel}`],
];
const FILES = [['the database', 'data/dojo.db'], ['a backup', 'data/backups/dojo-pre.db'], ['a data-folder file', 'data/notes.txt'], ['the keys file', 'secrets.yaml']];
const AGENTS = [['the main agent', MAIN], ['a helper allowed every file', HELPER], ['the Healer', HEALER]];
const REFUSED = /BLOCKED|refused|deny|not allowed|prohibited/i;

const published = (dir = path.join(home, '.dojo', 'out')): string[] =>
  !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? published(path.join(dir, e.name)) : [fs.readFileSync(path.join(dir, e.name)).subarray(0, 40).toString()]);
const leaked = () => published().filter((body) => /^SQLite format 3|DATA FOLDER COPY|KEYS FILE/.test(body));

describe('the same file is the same file however its path is spelled', () => {
  it('the home is reached through a link, so the link case is proven', () => {
    expect(realHome).not.toBe(home);
  });
  for (const [spelling, spell] of SPELLINGS) {
    for (const [who, agent] of AGENTS) {
      it.each(FILES)(`${spelling}: ${who} is refused share_file and share_publicly of %s`, async (_what, rel) => {
        expect(fs.existsSync(spell(rel))).toBe(true);
        expect(await text(agent, 'share_file', { path: spell(rel) })).toMatch(REFUSED);
        expect(await text(agent, 'share_publicly', { source_path: spell(rel) })).toMatch(REFUSED);
        expect(leaked()).toEqual([]);
      });
      it(`${spelling}: a share of the data folder by ${who} carries none of it`, async () => {
        await text(agent, 'share_publicly', { source_path: spell('data') });
        expect(leaked()).toEqual([]);
      });
    }
    it.each(FILES.filter(([what]) => what !== 'a data-folder file'))(`${spelling}: a helper's file_read of %s is refused`, async (_what, rel) => {
      expect(await text(HELPER, 'file_read', { path: spell(rel) })).toMatch(REFUSED);
    });
  }
  it('the keys file by its /.vol file number, which holds no name, is refused', async () => {
    const byNumber = `/.vol/${disk}/${fs.statSync(path.join(home, '.dojo', 'secrets.yaml')).ino}`;
    expect(fs.readFileSync(byNumber, 'utf8')).toContain('KEYS FILE');
    expect(await text(MAIN, 'share_file', { path: byNumber })).toMatch(REFUSED);
    expect(await text(HELPER, 'file_read', { path: byNumber })).toMatch(REFUSED);
  });
});
