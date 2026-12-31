// Google's upload address may redirect: the video is read from disk again and goes on with its upload headers.
// Real fetch against loopback servers that stand in for Google.

import { afterEach, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { fixture, googleCall } from './scripted-picture-provider.js';

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

async function service(answer: (req: http.IncomingMessage, body: string) => [number, Record<string, string>, object?]): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); }).on('end', () => {
      const [status, headers, json] = answer(req, body);
      res.writeHead(status, headers).end(JSON.stringify(json ?? {}));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it('a 307 of the upload to another host carries the whole video and its headers, without the key', async () => {
  const uploads: object[] = [];
  const seen = (req: http.IncomingMessage, body: string) => uploads.push(
    { url: req.url, body, command: req.headers['x-goog-upload-command'], offset: req.headers['x-goog-upload-offset'], key: req.headers['x-goog-api-key'] });
  const other = await service((req, body) => {
    seen(req, body);
    return [200, {}, { file: { name: 'files/f1', uri: 'https://files.example.com/f1', state: 'ACTIVE' } }];
  });
  let asked = '';
  const google: string = await service((req, body) => {
    if (req.url === '/upload/v1beta/files') return [200, { 'x-goog-upload-url': `${google}/u1` }];
    if (req.url === '/u1') { seen(req, body); return [307, { location: `${other}/u2` }]; }
    asked = body;
    return [200, {}, { candidates: [] }];
  });

  await dialGemini({ ...googleCall({ description: 'a poster', inputs: [fixture('clip.mp4', 'video-bytes')] }), baseUrl: google });

  const whole = { body: 'video-bytes', command: 'upload, finalize', offset: '0', key: undefined };
  expect(uploads).toEqual([{ url: '/u1', ...whole }, { url: '/u2', ...whole }]);
  expect(asked).toContain('https://files.example.com/f1');
});
