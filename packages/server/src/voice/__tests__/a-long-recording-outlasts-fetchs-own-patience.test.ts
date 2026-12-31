// whisper-server is silent until it has every word: a long recording is ended by its caller's signal, never by fetch's own clock.
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';

const whisper = vi.hoisted(() => ({ server: null as null | import('node:http').Server, hungUp: false, answerAfterMs: 0 }));
vi.mock('node:child_process', async (orig) => ({
  ...(await orig<object>()),
  spawn: (_file: string, argv: string[]) => {
    whisper.server = http.createServer((req, res) => {
      req.resume();
      if (req.method === 'GET') { res.end(); return; }
      res.on('close', () => { whisper.hungUp = !res.writableFinished; });
      setTimeout(() => res.end('{"text":"every word"}'), whisper.answerAfterMs);
    }).listen(Number(argv[argv.indexOf('--port') + 1]), '127.0.0.1');
    return Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
  },
}));
vi.mock('../model-manager.js', async (orig) => ({ ...(await orig<object>()), isWhisperInstalled: () => true, whisperPath: () => 'model' }));
vi.mock('node:fs', async (orig) => { const { default: fs } = await orig<{ default: typeof import('node:fs') }>(); return { default: { ...fs, existsSync: () => true } }; });

import { transcribeBuffer } from '../stt-service.js';

const usual = getGlobalDispatcher();
afterEach(() => { setGlobalDispatcher(usual); whisper.server?.closeAllConnections(); });

it('waits past fetch\'s clock, and hangs up at the caller\'s signal', async () => {
  setGlobalDispatcher(new Agent({ headersTimeout: 100 }));   // five minutes, made short
  whisper.answerAfterMs = 3000;
  const audio = Buffer.alloc(100);
  const hear = (signal: AbortSignal) => transcribeBuffer(audio, { modelKey: 'base.en', signal });
  expect((await hear(new AbortController().signal)).text).toBe('every word');

  const stop = new AbortController();
  const cut = hear(stop.signal);
  setTimeout(() => stop.abort(), 200);
  await expect(cut).rejects.toThrow();
  await vi.waitFor(() => expect(whisper.hungUp).toBe(true));
}, 15_000);
