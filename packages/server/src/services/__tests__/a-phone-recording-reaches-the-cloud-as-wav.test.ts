// A recording the cloud services do not take (an iMessage CAF) goes to them as WAV, and an answer that names no
// length is measured from the audio, so a per-minute price is never booked on nothing.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { pcmFloatToWav } from '../../voice/wav.js';

vi.mock('../../agent/effects/transcode.js', () => ({
  decodeToWav16kMono: async () => ({
    path: 'converted.wav', blob: new Blob([pcmFloatToWav(new Float32Array(16_000 * 30), 16_000)]), dispose: async () => {},
  }),
  extractAudioFromVideo: vi.fn(),
}));
vi.mock('../../voice/stt-service.js', () => ({ transcribeBuffer: vi.fn(), isWhisperBinaryAvailable: () => false }));
vi.mock('../../config/loader.js', () => ({ getProviderCredential: () => 'test-key' }));
vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => ({ base_url: 'https://api.example.com' }) }) }) }));

const { transcribeAudio } = await import('../transcription.js');
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe('a phone recording sent to a cloud model', () => {
  it.each([{}, { duration: 0 }])('arrives as WAV and its length is known when the answer adds %o', async (length) => {
    let file: File | null = null;
    globalThis.fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
      file = (init?.body as FormData).get('file') as File;
      return new Response(JSON.stringify({ text: 'hello', ...length }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;

    const result = await transcribeAudio(
      { agentId: 'a1', audio: { path: 'Audio Message.caf', blob: new Blob(['caff-bytes']) }, mimeType: 'audio/mpeg', filename: 'Audio Message.caf' },
      { kind: 'cloud', modelId: 'm', providerId: 'p', apiModelId: 'whisper-1' },
    );

    expect(file!.name).toBe('Audio Message.wav');
    expect(file!.type).toBe('audio/wav');
    expect(result).toMatchObject({ ok: true, durationSeconds: expect.closeTo(30, 0) });
  });
});
