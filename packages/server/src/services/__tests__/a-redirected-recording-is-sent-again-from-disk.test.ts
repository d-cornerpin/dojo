// A transcription address that redirects is followed as fetch follows it, and the recording is read from disk again.
// Real fetch against loopback servers that stand in for the service.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../voice/stt-service.js', () => ({ transcribeBuffer: vi.fn(), isWhisperBinaryAvailable: (): boolean => false }));
vi.mock('../../config/loader.js', () => ({ getProviderCredential: (): string => 'test-key' }));
const base = vi.hoisted(() => ({ url: '' }));
vi.mock('../../db/connection.js', () => ({ getDb: (): unknown => ({ prepare: () => ({ get: () => ({ base_url: base.url }) }) }) }));

const { transcribeAudio } = await import('../transcription.js');
const { abortInFlight } = await import('../../agent/shared-state.js');

const AGENT = 'redirect-agent';
const AUDIO = 'the whole recording, every byte of it';
const file = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'redirect-')), 'memo.mp3');
fs.writeFileSync(file, AUDIO);

type Seen = { host: string; line: string; key: string | undefined; whole: boolean };
let seen: Seen[] = [];
let servers: http.Server[] = [];
let cut = 0;

/** A stand-in: it reads the request whole, then `answer` says a redirect, or nothing for a transcript. */
async function service(host: string, answer: (url: string) => [number, string] | 'hang' | undefined): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); }).on('end', () => {
      seen.push({ host, line: `${req.method} ${req.url}`, key: req.headers.authorization, whole: body.includes(AUDIO) });
      const to = answer(req.url ?? '');
      if (to === 'hang') { res.on('close', () => { cut += 1; }); return; }
      if (to) res.writeHead(to[0], { location: to[1] }).end();
      else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: 'hello', duration: 1 }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const transcribe = async () => transcribeAudio(
  { agentId: AGENT, audio: { path: file, blob: await fs.openAsBlob(file) }, mimeType: 'audio/mpeg', filename: 'memo.mp3' },
  { kind: 'cloud', modelId: 'p/m', providerId: 'p', apiModelId: 'm' },
);

const FIRST = '/v1/audio/transcriptions';
beforeEach(() => { seen = []; cut = 0; });
afterEach(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } servers = []; });

it.each([307, 308])('a %i to another path on the same host gets the whole recording again, with the key', async (status) => {
  base.url = await service('a', (url) => (url === FIRST ? [status, '/moved/'] : undefined));
  expect(await transcribe()).toMatchObject({ ok: true, text: 'hello' });
  expect(seen).toEqual([
    { host: 'a', line: `POST ${FIRST}`, key: 'Bearer test-key', whole: true },
    { host: 'a', line: 'POST /moved/', key: 'Bearer test-key', whole: true },
  ]);
});

it.each([301, 302, 303])('a %i is asked for with GET and no recording', async (status) => {
  base.url = await service('a', (url) => (url === FIRST ? [status, '/result'] : undefined));
  expect(await transcribe()).toMatchObject({ ok: true, text: 'hello' });
  expect(seen[1]).toEqual({ host: 'a', line: 'GET /result', key: 'Bearer test-key', whole: false });
});

it('another host gets the recording without the key, and the key does not come back on the way home', async () => {
  let home = '';
  const other = await service('b', () => [307, `${home}/home`]);
  home = await service('a', (url) => (url === FIRST ? [307, `${other}/there`] : undefined));
  base.url = home;
  expect(await transcribe()).toMatchObject({ ok: true });
  expect(seen.slice(1)).toEqual([
    { host: 'b', line: 'POST /there', key: undefined, whole: true },
    { host: 'a', line: 'POST /home', key: undefined, whole: true },
  ]);
});

it('a loop of redirects ends after twenty with a plain reason', async () => {
  base.url = await service('a', () => [308, FIRST]);
  expect(await transcribe()).toMatchObject({ ok: false, code: 'HTTP_ERROR', error: expect.stringContaining('redirected more than 20 times') });
  expect(seen).toHaveLength(21);
});

it('a redirect to something that is not a web address is refused', async () => {
  base.url = await service('a', () => [307, 'data:application/json,{"text":"made up"}']);
  expect(await transcribe()).toMatchObject({ ok: false, error: expect.stringContaining('not to a web address') });
});

it('Stop during the second send cuts it on the wire and sends no third', async () => {
  base.url = await service('a', (url) => (url === FIRST ? [308, '/moved'] : 'hang'));
  const running = transcribe();
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  abortInFlight(AGENT, 'user-stop', { scope: 'all' });
  expect(await running).toMatchObject({ ok: false, code: 'STOPPED' });
  await vi.waitFor(() => expect(cut).toBe(1));
  expect(seen).toHaveLength(2);
});
