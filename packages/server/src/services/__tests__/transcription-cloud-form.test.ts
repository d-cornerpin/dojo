// The cloud request carries the whole recording, read from its file on disk, under the name the provider sees,
// and writes no second copy of it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The module under test pulls the local STT engines in at import time; they are
// not on this path at all and loading them would drag model management and a
// subprocess spawn into a unit test.
vi.mock('../../voice/stt-service.js', () => ({
  transcribeBuffer: vi.fn(),
  isWhisperBinaryAvailable: (): boolean => false,
}));
vi.mock('../../voice/model-manager.js', async (orig) => ({ ...(await orig<object>()), DEFAULT_WHISPER: 'base.en' }));

vi.mock('../transcription-model.js', () => ({
  getEffectiveTranscriptionModel: (): unknown => ({
    kind: 'cloud', modelId: 'openai/whisper-1', providerId: 'openai', apiModelId: 'whisper-1',
  }),
}));
vi.mock('../../config/loader.js', () => ({ getProviderCredential: (): string => 'test-key' }));
vi.mock('../../db/connection.js', () => ({
  getDb: (): unknown => ({
    prepare: () => ({ get: () => ({ base_url: 'https://api.openai.com' }) }),
  }),
}));

const { transcribeAudio } = await import('../transcription.js');

/** The bytes of the recording: recognisable, and not a WAV. */
const AUDIO = Buffer.from('MPEG-audio-bytes-that-must-reach-the-provider-intact', 'utf-8');

const file = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'cloud-form-')), 'memo.mp3');
fs.writeFileSync(file, AUDIO);
const RECORDING = { path: file, blob: await fs.openAsBlob(file) };

let sent: Request | null = null;
const realFetch = globalThis.fetch;

beforeEach(() => {
  sent = null;
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    sent = new Request('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', body: init?.body as BodyInit,
    });
    return new Response(JSON.stringify({ text: 'hello there', duration: 1.5 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('the cloud transcription request assembles from the file on disk', () => {
  it('carries the FULL audio under the file field, with the filename the provider sees', async () => {
    const result = await transcribeAudio({
      agentId: 'transcribe-form-agent',
      audio: RECORDING, mimeType: 'audio/mpeg', filename: 'memo.mp3', language: 'en',
    });
    expect(result.ok, 'the cloud path answered').toBe(true);
    expect(sent, 'the module called fetch').not.toBeNull();

    const form = await sent!.formData();
    const file = form.get('file');
    expect(file, 'the form carries a file part').toBeInstanceOf(Blob);
    const blob = file as File;
    expect(blob.size, 'every byte of the recording is in the body').toBe(AUDIO.length);
    expect(Buffer.from(await blob.arrayBuffer()).equals(AUDIO), 'byte-for-byte').toBe(true);
    expect(blob.name, 'the stable filename rides the part').toBe('memo.mp3');
    expect(blob.type).toBe('audio/mpeg');
    // The rest of the body is unchanged by the deletion and is asserted so a
    // future edit to this branch cannot quietly drop one.
    expect(form.get('model')).toBe('whisper-1');
    expect(form.get('language')).toBe('en');
    expect(form.get('response_format')).toBe('verbose_json');
  });

  it('and writes NOTHING to disk — no second copy of the user audio exists at any moment', async () => {
    const writeSync = vi.spyOn(fs, 'writeFileSync');
    const writeAsync = vi.spyOn(fs.promises, 'writeFile');
    const result = await transcribeAudio({
      agentId: 'transcribe-form-agent',
      audio: RECORDING, mimeType: 'audio/mpeg', filename: 'memo.mp3',
    });
    expect(result.ok).toBe(true);
    expect(writeSync.mock.calls.map((c) => String(c[0])), 'no synchronous write').toEqual([]);
    expect(writeAsync.mock.calls.map((c) => String(c[0])), 'no asynchronous write').toEqual([]);
  });
});

describe('a model that refuses verbose_json', () => {
  it('is asked once more for plain json, and no length is reported', async () => {
    const formats: Array<FormDataEntryValue | null> = [];
    globalThis.fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      const format = (init?.body as FormData).get('response_format');
      formats.push(format);
      return format
        ? new Response('response_format verbose_json is not supported', { status: 400 })
        : new Response(JSON.stringify({ text: 'hello there' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;

    const result = await transcribeAudio({ agentId: 'transcribe-form-agent', audio: RECORDING, mimeType: 'audio/mpeg', filename: 'memo.mp3' });

    expect(result).toMatchObject({ ok: true, text: 'hello there', durationSeconds: null });
    expect(formats).toEqual(['verbose_json', null]);
  });
});

it('streams a recording from disk with its media type and refuses a replay redirect', async () => {
  const { spoolRecording } = await import('../../agent/effects/transcode.js');
  const file = await spoolRecording(new Blob(['recording']).stream(), 100);
  try {
    await transcribeAudio({ agentId: 'a', audio: file, mimeType: 'audio/ogg', filename: 'hello.ogg' });
    expect(vi.mocked(fetch).mock.calls[0][1]?.redirect).toBe('error');
    const part = (await sent!.formData()).get('file') as File;
    expect([part.type, await part.text()]).toEqual(['audio/ogg','recording']);
  } finally { await file.dispose(); }
});

it('names the reason when the address answers with a redirect', async () => {
  globalThis.fetch = vi.fn(async () => { throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') }); }) as unknown as typeof globalThis.fetch;
  const result = await transcribeAudio({ agentId: 'a', audio: RECORDING, mimeType: 'audio/mpeg', filename: 'memo.mp3' });
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining('unexpected redirect') });
});
