// The model run (onnxruntime-node's synchronous `run`) must not freeze the server's event loop: during a
// phone call the outgoing audio goes out on timers. This drives synthesizeOnce with a real child process
// and a stand-in runtime whose run keeps its own processor busy for 400 ms.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const t = vi.hoisted(() => ({
  dir: (process.env.TMPDIR ?? '/tmp') + '/tts-child-test-' + process.pid,
}));

// The product resolves 'onnxruntime-node' through createRequire; the child it spawns requires this
// stand-in file instead. Its run keeps its own processor busy, like a real onnxruntime-node run does.
vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>();
  return {
    ...actual,
    default: actual,
    createRequire: () => ({
      resolve: (name: string) =>
        name === 'onnxruntime-node' ? path.join(t.dir, 'fake-ort.cjs') : actual.createRequire(import.meta.url).resolve(name),
    }),
  };
});

vi.mock('kokoro-js', () => {
  class FakeKokoroTTS {
    model: (inputs: Record<string, { type: string; data: BigInt64Array; dims: number[] }>) => Promise<{ waveform: { data: Float32Array } }>;
    constructor(model: FakeKokoroTTS['model']) {
      this.model = model;
    }
    async generate(text: string) {
      const inputs = {
        input_ids: { type: 'int64', data: BigInt64Array.from([...text], (c) => BigInt(c.charCodeAt(0))), dims: [1, text.length] },
      };
      const { waveform } = await this.model(inputs);
      // RawAudio, as the real generate hands it back.
      return { audio: waveform.data, sampling_rate: 24000, toWav: () => new Uint8Array(44) };
    }
  }
  return { KokoroTTS: FakeKokoroTTS, TextSplitterStream: class {} };
});
vi.mock('@huggingface/transformers', () => ({
  env: {},
  AutoTokenizer: { from_pretrained: async () => ({}) },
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
  listCustomVoices: () => [],
  installCustomVoicePatch: vi.fn(async () => undefined),
}));

beforeAll(() => {
  fs.mkdirSync(path.join(t.dir, 'model', 'onnx'), { recursive: true });
  fs.writeFileSync(path.join(t.dir, 'fake-ort.cjs'), `
class Tensor {
  constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; }
}
exports.Tensor = Tensor;
exports.InferenceSession = {
  create: () => Promise.resolve({
    run(feeds) {
      if (!(feeds.input_ids instanceof Tensor)) return Promise.reject(new Error('feeds.input_ids is not a Tensor'));
      const text = Array.from(feeds.input_ids.data, (c) => String.fromCharCode(Number(c))).join('');
      const until = Date.now() + 400;
      while (Date.now() < until) { /* busy, like a real model run */ }
      if (text.includes('explode')) return Promise.reject(new Error('model run exploded'));
      if (text.includes('die now')) process.kill(process.pid, 'SIGKILL');
      const samples = Float32Array.from(text, (c) => c.charCodeAt(0));
      return Promise.resolve({ waveform: { type: 'float32', data: samples, dims: [1, 1, samples.length] } });
    },
  }),
};
`);
});

afterAll(() => {
  fs.rmSync(t.dir, { recursive: true, force: true });
});

import { synthesizeOnce } from '../tts-service.js';

/** What the stand-in answers for a text: one sample per character. */
function samplesOf(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

describe('the server keeps running while the local voice is computed', () => {
  it('keeps its 20 ms ticks alive through a 400 ms model run', async () => {
    const gaps: number[] = [];
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      gaps.push(now - last);
      last = now;
    }, 20);
    const out = await synthesizeOnce('hello there');
    clearInterval(timer);
    expect(Array.from(out.pcm)).toEqual(samplesOf('hello there'));
    expect(out.sampleRate).toBe(24000);
    // A frozen event loop fires no ticks at all, so without this floor the gap check could pass vacuously.
    expect(gaps.length).toBeGreaterThanOrEqual(10);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(150);
  });

  it('answers two texts asked together, each with its own samples', async () => {
    const [a, b] = await Promise.all([synthesizeOnce('alpha'), synthesizeOnce('bravo')]);
    expect(Array.from(a.pcm)).toEqual(samplesOf('alpha'));
    expect(Array.from(b.pcm)).toEqual(samplesOf('bravo'));
  });

  it('a run that fails rejects that call only, and the next call works', async () => {
    await expect(synthesizeOnce('go explode')).rejects.toThrow('model run exploded');
    const out = await synthesizeOnce('after');
    expect(Array.from(out.pcm)).toEqual(samplesOf('after'));
  });

  it('after the child has died the next call starts a new one and works', async () => {
    await expect(synthesizeOnce('please die now')).rejects.toThrow();
    const out = await synthesizeOnce('fresh');
    expect(Array.from(out.pcm)).toEqual(samplesOf('fresh'));
  });
});
