// TTS service (branch v35): WAV encoding, clause queue, voice list, model load/retry.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

// The module does real work at import (it creates KOKORO_CACHE_DIR and sets
// transformers settings), so we mock its deps before importing it and
// point the cache dir at a temp path that afterAll() removes. The model now
// runs in a spawned child, so spawn is mocked with an EventEmitter that
// answers ready (or a load error) right away.
const t = vi.hoisted(() => ({
  dir: (process.env.TMPDIR ?? '/tmp') + '/tts-test-' + process.pid,
  generate: undefined as unknown,
  custom: [] as unknown[],
  spawns: 0,
  loadFails: false,
  tokenizerFails: false,
}));

vi.mock('node:child_process', () => ({
  spawn: () => {
    t.spawns += 1;
    const child = Object.assign(new EventEmitter(), {
      // Like the real child.send: the callback fires with no error on success.
      send: (_msg: unknown, cb?: (err?: Error) => void) => {
        setImmediate(() => cb?.());
        return true;
      },
      kill: () => true,
      unref: () => {},
    });
    setImmediate(() => child.emit('message', t.loadFails ? { loadError: 'net' } : { ready: true }));
    return child;
  },
}));

vi.mock('kokoro-js', () => ({
  // The product builds the class with (model, tokenizer); generate is what the tests steer.
  KokoroTTS: class {
    generate: (...a: unknown[]) => unknown;
    constructor(_model: unknown, _tokenizer: unknown) {
      this.generate = (...a: unknown[]) => (t.generate as (...x: unknown[]) => unknown)(...a);
    }
  },
  TextSplitterStream: class {},
}));
vi.mock('@huggingface/transformers', () => ({
  env: {},
  AutoTokenizer: { from_pretrained: async () => { if (t.tokenizerFails) throw new Error('tokenizer.json unreadable'); return {}; } },
  Tensor: class {
    type: string;
    data: unknown;
    dims: number[];
    constructor(type: string, data: unknown, dims: number[]) {
      this.type = type;
      this.data = data;
      this.dims = dims;
    }
  },
}));
vi.mock('../model-manager.js', () => ({
  KOKORO_MODEL_ID: 'm',
  KOKORO_CACHE_DIR: t.dir,
  ensureKokoroFiles: vi.fn(),
  isKokoroFullyDownloaded: () => true,
  kokoroLocalDir: () => path.join(t.dir, 'model'),
}));
vi.mock('../custom-voices.js', () => ({
  listCustomVoices: () => t.custom,
  installCustomVoicePatch: vi.fn(async () => undefined),
}));

import { pcmFloatToWav } from '../wav.js';
import { ClauseQueue, createClauseQueue, listVoices } from '../tts-service.js';

beforeEach(() => {
  t.custom = [];
  t.spawns = 0;
  t.loadFails = false;
  t.tokenizerFails = false;
});

afterAll(() => {
  fs.rmSync(t.dir, { recursive: true, force: true });
});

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

describe('listVoices', () => {
  it('lists 28 built-in voices with no custom entries', () => {
    const voices = listVoices();
    expect(voices.length).toBe(28);
    expect(voices[0]).toEqual({ id: 'af_heart', name: 'Heart', language: 'en-us', gender: 'Female' });
    const fable = voices.find((v) => v.id === 'bm_fable')!;
    expect(fable.language).toBe('en-gb');
    expect(fable.gender).toBe('Male');
    expect(new Set(voices.map((v) => v.id)).size).toBe(voices.length);
    expect(voices.every((v) => !('custom' in v))).toBe(true);
  });

  it('appends custom voices with a custom flag', () => {
    t.custom = [{ id: 'am_mine', name: 'Mine', language: 'en-us', gender: 'Male' }];
    const voices = listVoices();
    expect(voices.length).toBe(29);
    expect(voices[voices.length - 1]).toEqual({
      id: 'am_mine',
      name: 'Mine',
      language: 'en-us',
      gender: 'Male',
      custom: true,
    });
  });
});

describe('loadKokoro', () => {
  it('caches the loaded model across calls', async () => {
    vi.resetModules();
    const svc = await import('../tts-service.js');
    const a = svc.loadKokoro();
    const b = svc.loadKokoro();
    expect(a).toBe(b);
    const tts = await a;
    // One model child for both callers, and the instance answers like a KokoroTTS.
    expect(t.spawns).toBe(1);
    expect(svc.isKokoroLoaded()).toBe(true);
    expect(typeof tts.generate).toBe('function');
  });

  it('drops a failed load so the next call retries', async () => {
    t.loadFails = true;
    vi.resetModules();
    const svc = await import('../tts-service.js');
    await expect(svc.loadKokoro()).rejects.toThrow('net');
    await Promise.resolve();
    expect(svc.isKokoroLoaded()).toBe(false);
    t.loadFails = false;
    await expect(svc.loadKokoro()).resolves.toBeTruthy();
    expect(t.spawns).toBe(2);
  });

  it('a tokenizer that cannot be read starts no model process, and the next call loads', async () => {
    t.tokenizerFails = true;
    vi.resetModules();
    const svc = await import('../tts-service.js');
    await expect(svc.loadKokoro()).rejects.toThrow('tokenizer.json unreadable');
    expect(t.spawns).toBe(0);
    t.tokenizerFails = false;
    await expect(svc.loadKokoro()).resolves.toBeTruthy();
    expect(t.spawns).toBe(1);
  });
});

describe('synthesizeClauseStream', () => {
  it('yields one chunk per clause', async () => {
    const generate = vi.fn(async () => ({ audio: new Float32Array([0.1]), sampling_rate: 24000 }));
    t.generate = generate;
    vi.resetModules();
    const svc = await import('../tts-service.js');
    const q = svc.createClauseQueue();
    q.push('a', 'b');
    q.close();
    const chunks: svc.TtsChunk[] = [];
    for await (const c of svc.synthesizeClauseStream(q)) chunks.push(c);
    expect(chunks.map((c) => c.text)).toEqual(['a', 'b']);
    expect(chunks.every((c) => c.sampleRate === 24000)).toBe(true);
    expect(chunks.every((c) => c.pcm.length === 1)).toBe(true);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('yields nothing and never generates when aborted before iterating', async () => {
    const generate = vi.fn(async () => ({ audio: new Float32Array([0.1]), sampling_rate: 24000 }));
    t.generate = generate;
    vi.resetModules();
    const svc = await import('../tts-service.js');
    const q = svc.createClauseQueue();
    q.push('a');
    q.close();
    const ac = new AbortController();
    ac.abort();
    const chunks: svc.TtsChunk[] = [];
    for await (const c of svc.synthesizeClauseStream(q, svc.DEFAULT_VOICE, 1, ac.signal)) chunks.push(c);
    expect(chunks).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
  });
});
