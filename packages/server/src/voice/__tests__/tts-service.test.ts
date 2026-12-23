// The clause queue, WAV encoding, and one chunk of sound per clause.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { askedOfPhonon, samplesOf, setUpVoice } from './helpers/stand-in-voice.js';

vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));

import { pcmFloatToWav } from '../wav.js';
import { ClauseQueue, createClauseQueue, stopPhonon, synthesizeClauseStream, type TtsChunk } from '../tts-service.js';

beforeAll(() => setUpVoice());
afterAll(() => stopPhonon());

describe('pcmFloatToWav', () => {
  it('encodes a 16-bit PCM WAV header and clamps samples beyond +/-1', () => {
    const buf = pcmFloatToWav(new Float32Array([0, 1, -1, 0.5, -0.5, 2, -2]), 24000);
    expect(buf.length).toBe(58);
    expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(buf.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(buf.subarray(12, 16).toString('ascii')).toBe('fmt ');
    expect(buf.subarray(36, 40).toString('ascii')).toBe('data');
    expect(buf.readUInt32LE(4)).toBe(50); // 36 + dataSize
    expect(buf.readUInt32LE(16)).toBe(16);
    expect(buf.readUInt16LE(20)).toBe(1); // PCM
    expect(buf.readUInt16LE(22)).toBe(1); // mono
    expect(buf.readUInt32LE(24)).toBe(24000);
    expect(buf.readUInt32LE(28)).toBe(48000); // sampleRate * 2
    expect(buf.readUInt16LE(32)).toBe(2); // block align
    expect(buf.readUInt16LE(34)).toBe(16); // bits per sample
    expect(buf.readUInt32LE(40)).toBe(14); // dataSize
    const samples: number[] = [];
    for (let i = 44; i < buf.length; i += 2) samples.push(buf.readInt16LE(i));
    expect(samples).toEqual([0, 32767, -32768, 16383, -16384, 32767, -32768]);
  });

  it('encodes an empty PCM buffer as a header-only WAV', () => {
    const buf = pcmFloatToWav(new Float32Array([]), 16000);
    expect(buf.length).toBe(44);
    expect(buf.readUInt32LE(40)).toBe(0);
  });
});

describe('ClauseQueue', () => {
  it('trims empty clauses and yields only the non-empty ones', async () => {
    const q = createClauseQueue();
    q.push('  a ', '', '   ', 'b');
    const got: string[] = [];
    const consumer = (async () => { for await (const c of q) got.push(c); })();
    q.close();
    q.close(); // idempotent — must not throw
    await consumer;
    expect(got).toEqual(['a', 'b']);
  });

  it('a waiting consumer is woken by push and ends on close', async () => {
    const q = createClauseQueue();
    const got: string[] = [];
    const consumer = (async () => { for await (const c of q) got.push(c); })();
    q.push('one');
    await new Promise((r) => setTimeout(r, 0));
    q.push(' two ');
    q.close();
    await consumer;
    expect(got).toEqual(['one', 'two']);
  });

  it('a consumer waiting on an empty queue ends after close()', async () => {
    const q = createClauseQueue();
    const got: string[] = [];
    const consumer = (async () => { for await (const c of q) got.push(c); })();
    await new Promise((r) => setTimeout(r, 0));
    q.close();
    await consumer;
    expect(got).toEqual([]);
  });

  it('createClauseQueue returns a ClauseQueue instance', () => {
    expect(createClauseQueue()).toBeInstanceOf(ClauseQueue);
  });
});

describe('synthesizeClauseStream', () => {
  const chunksOf = async (signal?: AbortSignal): Promise<TtsChunk[]> => {
    const q = createClauseQueue();
    q.push('one', 'two');
    q.close();
    const chunks: TtsChunk[] = [];
    for await (const c of synthesizeClauseStream(q, 'v', 1, signal)) chunks.push(c);
    return chunks;
  };

  it('asks nothing when aborted before the first clause', async () => {
    expect(await chunksOf(AbortSignal.abort())).toEqual([]);
    expect(askedOfPhonon()).toEqual([]);
  });

  it('yields one chunk per clause', async () => {
    const chunks = await chunksOf();
    expect(chunks.map((c) => c.text)).toEqual(['one', 'two']);
    expect(chunks.every((c) => c.sampleRate === 24000)).toBe(true);
    expect(Array.from(chunks[0].pcm)).toEqual(Array.from(Float32Array.from(samplesOf('one'))));
  });
});
