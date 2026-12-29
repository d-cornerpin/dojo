// A long dictation through the shipped slicing AND the real transformers.js pipeline, generate loop and token
// limit (floor(seconds) * 6). Only the two ONNX sessions are stand-ins: they "hear" numbered words in the sound.
import { expect, it, vi } from 'vitest';
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn() {}, info() {}, error() {}, debug() {} }) }));
vi.mock('../model-manager.js', () => ({ WHISPER_MODELS: {}, moonshineLocalDir: () => '.', isMoonshineFullyDownloaded: () => true }));
const pieces = vi.hoisted(() => [] as number[]);
vi.mock('@huggingface/transformers', async (orig) => {
  const T = await orig<any>();
  const ort: any = (await import('onnxruntime-node')).default ?? await import('onnxruntime-node');
  const START = 1, EOS = 2, BASE = 10, VOCAB = 1000;
  const wordsIn = (pcm: Float32Array): number[] => {
    const out: number[] = [];
    for (let i = 0; i < pcm.length;) {
      if (pcm[i] < 0.05) { i++; continue; }
      let j = i; while (j < pcm.length && Math.abs(pcm[j] - pcm[i]) < 0.0004) j++;
      if (j - i > 1600) out.push(BASE + Math.round((pcm[i] - 0.1) * 1000));
      i = j;
    }
    return out;
  };
  const encoder = { inputNames: ['input_values'], config: {}, run: async (f: any) => {
    const w = [START, ...wordsIn(f.input_values.data), EOS];
    pieces.push(f.input_values.data.length);
    // The published Moonshine front end: three unpadded convolutions (127/64, 7/3, 3/2); no frame, no run.
    const n = f.input_values.data.length; const c = Math.floor((Math.floor((Math.floor((n - 127) / 64) + 1 - 7) / 3) + 1 - 3) / 2) + 1;
    if (!(c >= 1)) throw Error('Conv: Invalid input shape');
    return { last_hidden_state: new ort.Tensor('float32', Float32Array.from(w), [1, w.length, 1]) };
  } };
  const decoder = { inputNames: ['input_ids', 'encoder_hidden_states'], config: {}, run: async (f: any) => {
    const w = [...f.encoder_hidden_states.data]; const ids = f.input_ids.data; const last = Number(ids[ids.length - 1]);
    const logits = new Float32Array(VOCAB * ids.length).fill(-10);
    logits[VOCAB * (ids.length - 1) + (w[w.indexOf(last) + 1] ?? EOS)] = 10;
    return { logits: new ort.Tensor('float32', logits, [1, ids.length, VOCAB]) };
  } };
  return { ...T, pipeline: async () => {
    const config = new T.PretrainedConfig({ model_type: 'moonshine', is_encoder_decoder: true, decoder_num_hidden_layers: 1, encoder_num_hidden_layers: 1,
      decoder_num_key_value_heads: 1, encoder_num_key_value_heads: 1, hidden_size: 8, decoder_num_attention_heads: 1, encoder_num_attention_heads: 1 });
    const model = new T.MoonshineForConditionalGeneration(config, { model: encoder, decoder_model_merged: decoder },
      { generation_config: { decoder_start_token_id: START, bos_token_id: START, eos_token_id: EOS } });
    const fe = Object.assign(async (a: Float32Array) => ({ input_values: new T.Tensor('float32', a, [1, a.length]) }),
      { feature_extractor: { config: { sampling_rate: 16000 } },
        batch_decode: (t: any) => t.tolist().map((r: bigint[]) => r.map(Number).filter((x) => x >= BASE).map((x) => 'w' + (x - BASE)).join(' ')) });
    return new T.AutomaticSpeechRecognitionPipeline({ task: 'automatic-speech-recognition', model, processor: fe, tokenizer: {} });
  } };
});
import { transcribeBuffer, pcmFloatToWav } from '../stt-service.js';

/** `n` words of 220 ms with 60 ms between them (about 3.5 a second), then `quietMs` of near silence. */
const speech = (n: number, quietMs: number): Float32Array => {
  const step = 0.28 * 16000, on = 0.22 * 16000;
  const out = new Float32Array(Math.round(n * step + quietMs * 16));
  for (let w = 0; w < n; w++) out.fill(0.1 + w / 1000, Math.round(w * step), Math.round(w * step + on));
  return out;
};

it('no word is lost at any length around the cut', async () => {
  const lost: string[] = []; let failed = 0, sums = 0;
  for (let n = 90; n <= 330; n++) for (const quiet of [0, 250]) {   // 25 s to 92 s; the page ends an utterance 250 ms after the last sound
    pieces.length = 0;
    const pcm = speech(n, quiet);
    try {
      const { text } = await transcribeBuffer(pcmFloatToWav(pcm, 16000));
      const got = text.split(' ').filter(Boolean); const want = Array.from({ length: n }, (_, i) => 'w' + i);
      sums += pieces.reduce((a, b) => a + b, 0) === pcm.length ? 0 : 1;
      const miss = want.filter((w) => !got.includes(w)); const twice = got.length - new Set(got).size;
      if (miss.length || twice) lost.push(`${(pcm.length / 16000).toFixed(2)}s quiet ${quiet}: lost [${miss}] twice ${twice}, last piece ${pieces.at(-1)! / 16} ms`);
    } catch (e) { failed++; lost.push(`${(pcm.length / 16000).toFixed(2)}s THREW ${String(e).slice(0, 80)} last piece ${pieces.at(-1)! / 16} ms`); }
  }
  console.log(JSON.stringify({ cases: 482, bad: lost.length, failed, sums, sample: lost.slice(0, 14) }, null, 1));
  expect([failed,sums]).toEqual([0,0]);
  expect(lost).toEqual([]);
}, 120000);

it('a recording a hair over 30 seconds is not thrown away', async () => {
  const bad: string[] = [];
  for (let ms = 29_700; ms <= 30_300; ms += 5) {
    const n = Math.floor((ms - 250) / 280); const pcm = new Float32Array(ms * 16); pcm.set(speech(n, 0).subarray(0, pcm.length));
    pieces.length = 0;
    try { const got = (await transcribeBuffer(pcmFloatToWav(pcm, 16000))).text.split(' ').length; if (got !== n) bad.push(`${ms} ms: ${got} of ${n}`); }
    catch (e) { bad.push(`${ms} ms threw ${String(e).slice(0, 50)}, last piece ${pieces.at(-1)} samples`); }
  }
  console.log('JUST OVER', bad.length, bad.slice(0, 12));
  expect(bad).toEqual([]);
}, 30000);

it('no piece is over 30 s and none under 10 s, whatever the length', async () => {
  let min = Infinity, max = 0;
  for (let s = 30.01; s < 400; s += 27.37) {
    pieces.length = 0; const pcm = Float32Array.from({ length: Math.round(s * 16000) }, (_, i) => ((i * 7919) % 97) / 5000);
    await transcribeBuffer(pcmFloatToWav(pcm, 16000));
    min = Math.min(min, ...pieces); max = Math.max(max, ...pieces);
  }
  console.log('PIECES s', min / 16000, max / 16000);
  expect(max).toBeLessThanOrEqual(480000); expect(min).toBeGreaterThan(160000);
}, 120000);
it('longer recordings and faster speech, cut mid-word when there is no quiet place', async () => {
  let bad = 0, cases = 0; const sample: string[] = [];
  for (const [step, on] of [[0.28, 0.22], [0.2, 0.15], [0.45, 0.4]] as const) for (let sec = 92; sec < 330; sec += 3.7) {
    const n = Math.min(850, Math.floor(sec / step)); const pcm = new Float32Array(Math.round(n * step * 16000 + 4000));
    for (let w = 0; w < n; w++) pcm.fill(0.1 + w / 1000, Math.round(w * step * 16000), Math.round((w * step + on) * 16000));
    const got = (await transcribeBuffer(pcmFloatToWav(pcm, 16000))).text.split(' ').filter(Boolean); cases++;
    const miss = n - new Set(got).size, twice = got.length - new Set(got).size;
    if (miss || twice) { bad++; if (sample.length < 6) sample.push(`${(pcm.length / 16000).toFixed(1)}s step ${step}: missing ${miss} twice ${twice}`); }
  }
  expect(bad).toBe(0);
  console.log('LONG', JSON.stringify({ cases, bad, sample }));
}, 120000);

it('cuts where the sound is quiet near the middle, even with loud material on both sides', async () => {
  pieces.length = 0;
  const pcm = new Float32Array(32 * 16000).fill(0.04);
  pcm.fill(0, 15 * 16000, 15 * 16000 + 320);
  await transcribeBuffer(pcmFloatToWav(pcm, 16000));
  expect(pieces).toEqual([240160, 271840]);
});
