// A picture address that does not answer ends the deck call with its error; one that answers is embedded.

import { describe, it, expect, vi } from 'vitest';
import http from 'node:http';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { text } = await scratchDojo('pptx-picture-address', {});
const deck = (url: string) => text(MAIN, 'office_create_presentation', {
  filename: 'Deck.pptx', slides: [{ layout: 'blank', elements: [{ type: 'image', x: 0, y: 0, w: 1, h: 1, url }] }],
});
const listen = (server: http.Server) => new Promise<number>((done) => server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port)));

describe('a PowerPoint picture address that does not answer', () => {
  it('ends the call with its error and the address', async () => {
    const server = http.createServer();
    const port = await listen(server);
    await new Promise((done) => server.close(done));
    const address = `http://127.0.0.1:${port}/a.png`;
    const answer = await deck(address);
    expect(answer).toContain('Error creating presentation');
    expect(answer).toContain(address);
  }, 10_000);

  it('does not stop a picture that answers from being embedded', async () => {
    const server = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end('PICTURE'));
    const port = await listen(server);
    try {
      expect(await deck(`http://127.0.0.1:${port}/a.png`)).not.toContain('Error creating presentation');
    } finally {
      server.close();
    }
  });
});
