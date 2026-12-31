// Speech turned into text on this Mac can be ended: by the owner's Stop, and by a time limit if it never finishes.
import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ say: vi.fn(), ready: Promise.resolve(), ffmpeg: null as null | { kill: ReturnType<typeof vi.fn> } }));
vi.mock('@huggingface/transformers', () => ({ pipeline: async () => { await engine.ready; return Object.assign(engine.say, { dispose: async () => {} }); } }));
vi.mock('../../voice/model-manager.js', async (orig) => ({ ...(await orig<object>()), isMoonshineFullyDownloaded: () => true, moonshineLocalDir: () => 'moonshine' }));
vi.mock('../../voice/stt-service.js', async (orig) => ({ ...(await orig<object>()), isWhisperBinaryAvailable: () => false }));
vi.mock('../transcription-model.js', () => ({ getEffectiveTranscriptionModel: () => ({ kind: 'local', localEngine: 'moonshine' }) }));
vi.mock('../../agent/effects/proc.js', () => ({ spawnAuthorized: () => engine.ffmpeg = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill: vi.fn() }) }));

import { transcribeAudio } from '../transcription.js';
import { abortInFlight } from '../../agent/shared-state.js';
import { pcmFloatToWav } from '../../voice/wav.js';

/** A 70-second recording, which the engine hears in three pieces. */
const recording = () => ({ path: 'recording.wav', blob: new Blob([pcmFloatToWav(new Float32Array(70 * 16000), 16000)]) });
const ask = (agentId: string, filename = 'a.wav') => transcribeAudio({ agentId, audio: recording(), mimeType: 'audio/wav', filename });

let limit: AbortController;
let limitsAsked: number[];
beforeEach(() => {
  engine.say.mockReset();
  limit = new AbortController();
  limitsAsked = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { limitsAsked.push(ms); return limit.signal; });
});

it('the model still loading is not counted against the recording, and Stop works then too', async () => {
  let loaded = () => {};
  engine.ready = new Promise(resolve => { loaded = resolve; });
  const stopped = ask('loading-stopped');
  const waiting = ask('loading');
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(limitsAsked).toEqual([]);
  abortInFlight('loading-stopped', 'user-stop', { scope: 'all' });
  expect(await stopped).toMatchObject({ ok: false, code: 'STOPPED' });
  engine.say.mockResolvedValue({ text: 'words' });
  loaded();
  expect(await waiting).toMatchObject({ ok: true, text: 'words words words' });
  expect(limitsAsked).toEqual([670_000]);
});

it('Stop ends it at once, and no further piece is heard', async () => {
  let finishPiece = () => {};
  engine.say.mockImplementation(() => new Promise(resolve => { finishPiece = () => resolve({ text: 'words' }); }));
  const answer = ask('stopped');
  await vi.waitFor(() => expect(engine.say).toHaveBeenCalledTimes(1));
  abortInFlight('stopped', 'user-stop', { scope: 'all' });
  expect(await answer).toMatchObject({ ok: false, code: 'STOPPED' });
  finishPiece();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(engine.say).toHaveBeenCalledTimes(1);
});

it('gives up after ten minutes beyond the length of the recording, and says so', async () => {
  engine.say.mockImplementation(() => new Promise(() => {}));
  const answer = ask('slow');
  await vi.waitFor(() => expect(engine.say).toHaveBeenCalled());
  limit.abort();
  expect(await answer).toMatchObject({ ok: false, error: expect.stringContaining('gave up after 11 minutes') });
  expect(limitsAsked).toEqual([670_000]);
});

it('a conversion that never finishes is ended too', async () => {
  const answer = ask('damaged', 'a.mp4');
  await vi.waitFor(() => expect(engine.ffmpeg).not.toBeNull());
  limit.abort();
  expect(await answer).toMatchObject({ ok: false, error: expect.stringContaining('did not finish within the time limit') });
  expect(engine.ffmpeg!.kill).toHaveBeenCalledWith('SIGKILL');
});
