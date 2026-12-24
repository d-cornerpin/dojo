// A picture address in a PowerPoint is fetched by the server, so a helper whose network setting is none is refused
// every such address, on any slide; the main agent's deck fetches it as before.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const NO_NETWORK = { file_read: ['~/work/**'], file_write: ['~/work/**'], exec_allow: [], exec_deny: [], network_domains: 'none', max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [] };
const { text, blocked, run } = await scratchDojo('pptx-no-network', {}, NO_NETWORK);
const picture = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')));
beforeAll(() => new Promise<void>((done) => picture.listen(0, '127.0.0.1', done)));
afterAll(() => { picture.close(); });
const pictureUrl = () => `http://127.0.0.1:${(picture.address() as { port: number }).port}/a.png`;
const elementDeck = () => ({ filename: 'Deck.pptx', slides: [{ layout: 'blank', elements: [{ type: 'image', x: 0, y: 0, w: 1, h: 1, url: pictureUrl() }] }] });
const secondSlideDeck = () => ({ filename: 'Deck.pptx', slides: [{ layout: 'title', title: 'Hello' }, { layout: 'image', image_url: pictureUrl() }] });

describe('a helper without network gets no deck picture from the web', () => {
  it('a picture element address is refused', async () => {
    expect(blocked(await run(HELPER, 'office_create_presentation', elementDeck()))).toBe(true);
  });
  it('an address on the second slide is refused too', async () => {
    expect(blocked(await run(HELPER, 'office_create_presentation', secondSlideDeck()))).toBe(true);
  });
  it('the main agent builds the same deck', async () => {
    expect(await text(MAIN, 'office_create_presentation', elementDeck())).toMatch(/PowerPoint presentation created/);
    expect(await text(MAIN, 'office_create_presentation', secondSlideDeck())).toMatch(/PowerPoint presentation created/);
  });
});
