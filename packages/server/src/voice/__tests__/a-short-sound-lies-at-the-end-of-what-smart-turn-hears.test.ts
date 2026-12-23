// Smart Turn was trained on 8 s windows that end shortly after the last sound, with silence before a shorter one.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { VOICE_ROOT } from '../model-manager.js';

const heard = vi.hoisted((): { window: Float32Array } => ({ window: new Float32Array(0) }));
vi.mock('onnxruntime-node', () => ({
  default: { InferenceSession: { create: async () => ({ run: async () => ({ logits: { data: [0.9] } }) }) }, Tensor: class {} },
}));
vi.mock('@huggingface/transformers', () => ({
  WhisperFeatureExtractor: class {
    constructor() {
      return async (audio: Float32Array) => { heard.window = audio; return { input_features: { data: [0], dims: [1, 1] } }; };
    }
  },
}));

import { predictTurnComplete } from '../smart-turn.js';

const MODEL_PATH = path.join(VOICE_ROOT, 'smart-turn', 'smart-turn-v3.2-cpu.onnx');
const MS = 16;   // samples at 16 kHz
/** A tone of `soundMs` at `level`, then `quietMs` of silence. */
const spoken = (soundMs: number, quietMs: number, level = 0.3): Float32Array =>
  Float32Array.from({ length: (soundMs + quietMs) * MS }, (_, i) => (i < soundMs * MS ? level * Math.sin(i / 5) : 0));
/** Milliseconds of silence before and after the sound in the window the model got. */
const around = async (pcm: Float32Array): Promise<{ total: number; before: number; after: number }> => {
  await predictTurnComplete(pcm, 16000);
  const loud = [...heard.window].map((v, i) => (Math.abs(v) > 0.1 ? i : -1)).filter((i) => i >= 0);
  const w = heard.window.length;
  return { total: w / MS, before: Math.round(loud[0] / MS), after: Math.round((w - 1 - loud[loud.length - 1]) / MS) };
};

beforeAll(() => {
  fs.mkdirSync(path.dirname(MODEL_PATH), { recursive: true });
  fs.writeFileSync(MODEL_PATH, Buffer.alloc(10));
});
afterAll(() => { fs.unlinkSync(MODEL_PATH); });

describe('a short sound lies at the end of what Smart Turn hears', () => {
  it.each([
    { title: 'the silence goes before it, and 200 ms of a long quiet stay after it', pcm: spoken(2000, 600), before: 5800, after: 200 },
    { title: 'a quiet shorter than that stays as it is', pcm: spoken(2000, 100), before: 5900, after: 100 },
    { title: 'a sound longer than the window keeps its end', pcm: spoken(10_000, 600), before: 0, after: 200 },
    { title: 'a faint sound is a sound', pcm: spoken(2000, 600, 0.008), before: 5800, after: 200 },
  ])('$title', async ({ pcm, before, after }) => {
    expect(await around(pcm)).toEqual({ total: 8000, before, after });
  });
});
