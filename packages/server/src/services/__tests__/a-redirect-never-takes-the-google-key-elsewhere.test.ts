// A call that carries the Google key follows no redirect: the host a redirect names is never asked.
// Real fetch against loopback servers that stand in for Google and for another site.
import { afterEach, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { checkGoogleKey, dialGemini, listGoogleImageModels } from '../image-gemini.js';
import { fixture, googleCall } from './scripted-picture-provider.js';

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

async function service(answer: (url: string) => [number, Record<string, string>]): Promise<string> {
  const server = http.createServer((req, res) => {
    req.resume().on('end', () => res.writeHead(...answer(req.url ?? '')).end('{}'));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it('no keyed call follows a redirect to another host', async () => {
  const elsewhere: string[] = [];
  const other = await service((url) => { elsewhere.push(url); return [200, {}]; });
  const google = await service((url) => [307, { location: `${other}${url}` }]);
  const call = () => ({ ...googleCall({ description: 'a poster' }), baseUrl: google });
  const video = () => ({ ...googleCall({ description: 'a poster', inputs: [fixture('clip.mp4', 'video-bytes')] }), baseUrl: google });

  await expect(checkGoogleKey(google, 'k')).rejects.toThrow();
  await expect(listGoogleImageModels(google, 'k')).rejects.toThrow();
  await expect(dialGemini(call())).rejects.toThrow();
  await expect(dialGemini(video())).rejects.toThrow();

  expect(elsewhere).toEqual([]);
});
