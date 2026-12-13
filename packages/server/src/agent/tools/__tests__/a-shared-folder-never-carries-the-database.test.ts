// A folder published with share_publicly never carries the Dojo's database files or its backups,
// while ordinary files and the logs folder still go out. Driven through the tool executor in a scratch home.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('share-db', {
  '.dojo/data/backups/dojo-pre.db': 'BACKUP', '.dojo/logs/dojo.log': 'some log text', 'pictures/a.txt': 'some text',
  '.dojo/backups/20261201-101500/dojo.db': 'BACKUP', '.dojo/backups/20261201-101500/prompts/backup-note.md': 'a note',
});

const published = (dir = path.join(home, '.dojo', 'out')): string[] =>
  !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? published(path.join(dir, e.name)) : [e.name]);
const share = (who: string, rel: string) => text(who, 'share_publicly', { source_path: path.join(home, rel) });
const noDatabase = () => {
  expect(published().filter((n) => n.startsWith('dojo.db') || n.endsWith('.db'))).toEqual([]);
};

describe('a shared folder never carries the database', () => {
  it('the data folder publishes no database file', async () => {
    await share(MAIN, '.dojo/data');
    noDatabase();
  });
  it('the Dojo folder publishes no database file', async () => {
    await share(MAIN, '.dojo');
    noDatabase();
  });
  it('a backup folder shared by itself publishes no database file', async () => {
    await share(MAIN, '.dojo/data/backups');
    noDatabase();
  });
  it('a folder holding only a database file says nothing could be shared and leaves no share folder', async () => {
    const out = path.join(home, '.dojo', 'out');
    const before = fs.existsSync(out) ? fs.readdirSync(out).length : 0;
    const reply = await share(MAIN, '.dojo/data/backups');
    expect(reply).toMatch(/^Error sharing file/);
    expect(reply).not.toContain('Public URL');
    expect(fs.existsSync(out) ? fs.readdirSync(out).length : 0).toBe(before);
  });
  it('an ordinary folder still publishes its files', async () => {
    await share(MAIN, 'pictures');
    expect(published()).toContain('a.txt');
  });
  it('the logs folder still publishes the log', async () => {
    await share(MAIN, '.dojo/logs');
    expect(published()).toContain('dojo.log');
  });
  it('a helper allowed every file publishes no database file either', async () => {
    await share(HELPER, '.dojo/data');
    noDatabase();
  });
  it('a link to the data folder publishes no database file', async () => {
    fs.symlinkSync(path.join(home, '.dojo', 'data'), path.join(home, 'data-alias'));
    await share(MAIN, 'data-alias');
    noDatabase();
  });
  it('a second share of the Dojo folder does not carry the first', async () => {
    const out = path.join(home, '.dojo', 'out');
    for (let i = 0; i < 2; i++) expect(await share(MAIN, '.dojo')).toContain('/share/');
    expect(fs.readdirSync(out).filter((slug) => fs.existsSync(path.join(out, slug, 'out')))).toEqual([]);
  });
  it('a share of the Dojo folder spelled in capitals does not carry the publish folder', async () => {
    const out = path.join(home, '.dojo', 'out');
    expect(await share(MAIN, '.DOJO')).toContain('/share/');
    expect(fs.readdirSync(out).filter((slug) => fs.existsSync(path.join(out, slug, 'out')))).toEqual([]);
  });
  it('a dated backup folder publishes neither of its files', async () => {
    await share(MAIN, '.dojo/backups/20261201-101500');
    expect(published().filter((n) => n === 'dojo.db' || n === 'backup-note.md')).toEqual([]);
  });
});
