// A PowerPoint the Dojo builds may upload to OneDrive, so every picture it embeds is asked as a file leaving the
// Mac: a picture element naming the database, a backup, the keys file or a .env is refused, a helper is refused a
// file outside its folders, and a web-address field holding a path on the Mac is refused before the deck is built.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import http from 'node:http';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const FOLDER_ONLY = { file_read: ['~/work/**'], file_write: ['~/work/**'], exec_allow: [], exec_deny: [], network_domains: 'none', max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [] };
const { home, text, blocked, run } = await scratchDojo('pptx-embeds', {
  '.dojo/data/backups/dojo-pre.db': 'SQLite format 3 BACKUP',
  '.dojo/secrets.yaml': 'key: value\n', 'code/site/.env': 'PORT=3000\n', 'pictures/a.png': 'PICTURE', 'work/b.png': 'PICTURE',
}, FOLDER_ONLY);
const at = (...rel: string[]) => path.join(home, ...rel);
const element = (picture: Record<string, string>) => ({ filename: 'Deck.pptx', slides: [{ layout: 'blank', elements: [{ type: 'image', x: 0, y: 0, w: 1, h: 1, ...picture }] }] });
const picture = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end('PICTURE'));
beforeAll(() => new Promise<void>((done) => picture.listen(0, '127.0.0.1', done)));
afterAll(() => { picture.close(); });
const pictureUrl = () => `http://127.0.0.1:${(picture.address() as { port: number }).port}/a.png`;
const deck = (agent: string, args: Record<string, unknown>) => text(agent, 'office_create_presentation', args);

describe('a PowerPoint never embeds a file the gate did not grant', () => {
  it.each([
    ['the database', at('.dojo', 'data', 'dojo.db')],
    ['a backup', at('.dojo', 'data', 'backups', 'dojo-pre.db')],
    ['the keys file', at('.dojo', 'secrets.yaml')],
    ['a project .env', at('code', 'site', '.env')],
  ])('a picture element naming %s is refused for the main agent', async (_what, file) => {
    expect(blocked(await run(MAIN, 'office_create_presentation', element({ path: file })))).toBe(true);
  });
  it('a helper is refused a picture outside its folders', async () => {
    expect(blocked(await run(HELPER, 'office_create_presentation', element({ path: at('pictures', 'a.png') })))).toBe(true);
  });
  it.each([
    ['an element url', element({ url: at('.dojo', 'data', 'dojo.db') })],
    ['an element url in capitals', element({ url: 'HTTP://x/../../etc/hosts' })],
    ['a slide image_url', { filename: 'Deck.pptx', slides: [{ layout: 'image', image_url: at('.dojo', 'secrets.yaml') }] }],
  ])('%s holding a path on the Mac is refused', async (_what, args) => {
    expect(await deck(MAIN, args)).toMatch(/is not a web address/);
  });
  it.each([
    ['an ordinary picture path', MAIN, element({ path: at('pictures', 'a.png') })],
    ['a picture inside the helper folder', HELPER, element({ path: at('work', 'b.png') })],
    ['a web address', MAIN, () => element({ url: pictureUrl() })],
  ])('%s is not refused', async (_what, agent, make) => {
    const args = typeof make === 'function' ? make() : make;
    const result = await run(agent, 'office_create_presentation', args);
    expect(blocked(result)).toBe(false);
    expect(await deck(agent, args)).not.toMatch(/is not a web address|block list/);
  });
});
