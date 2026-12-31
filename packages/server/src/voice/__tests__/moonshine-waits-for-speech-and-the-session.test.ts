import { afterEach, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ warn: vi.fn(), dispose: vi.fn(), say: vi.fn() }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: h.warn, info: vi.fn() }) }));
vi.mock('../model-manager.js', () => ({ WHISPER_MODELS: {}, moonshineLocalDir: () => '.', isMoonshineFullyDownloaded: () => true }));
vi.mock('@huggingface/transformers', () => ({ pipeline: async () => Object.assign(h.say, { dispose: h.dispose }) }));
import { ensureSttReady, transcribeBuffer, pcmFloatToWav } from '../stt-service.js';

afterEach(() => { vi.useRealTimers(); });
it('protects a final utterance after close and takes no lasting claim for late words', async () => {
  vi.useFakeTimers();
  const session = new AbortController();
  await ensureSttReady(undefined, session.signal);
  await vi.advanceTimersByTimeAsync(125000);
  expect(h.dispose).not.toHaveBeenCalled();
  let finish!: () => void;
  h.say.mockImplementation(() => new Promise(resolve => { finish = () => resolve({ text: 'done' }); }));
  session.abort();
  const work = transcribeBuffer(pcmFloatToWav(new Float32Array(16000), 16000), { session: session.signal });
  await vi.advanceTimersByTimeAsync(180000);
  expect(h.dispose).not.toHaveBeenCalled();
  finish();
  expect((await work).text).toBe('done');
  await vi.advanceTimersByTimeAsync(119999);
  expect(h.dispose).not.toHaveBeenCalled();
  h.dispose.mockRejectedValueOnce(Error('dispose failed'));
  await vi.advanceTimersByTimeAsync(1);
  expect(h.dispose).toHaveBeenCalledTimes(1);
  expect(h.warn).toHaveBeenCalledWith('Idle close failed', { key: 'moonshine-base', error: 'Error: dispose failed' });
});

it('passes every sample once in bounded pieces in order', async () => {
  vi.useFakeTimers();
  const lengths: number[] = [];
  h.say.mockImplementation(async (samples: Float32Array) => { lengths.push(samples.length); return { text: 'part' + lengths.length }; });
  const result = await transcribeBuffer(pcmFloatToWav(new Float32Array(65 * 16000), 16000));
  expect(result.text).toBe('part1 part2 part3');
  expect(Math.max(...lengths)).toBeLessThanOrEqual(30 * 16000);
  expect(lengths.reduce((a,b) => a + b, 0)).toBe(65 * 16000);
  await vi.advanceTimersByTimeAsync(120000);
});

it('a disposal that never returns cannot strand later speech', async () => {
  vi.useFakeTimers();
  await ensureSttReady();
  h.dispose.mockImplementationOnce(() => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(120001);
  const ready = ensureSttReady();
  await vi.advanceTimersByTimeAsync(5000);
  await ready;
  expect(h.warn).toHaveBeenCalledWith('Idle close failed', { key: 'moonshine-base', error: 'Error: Moonshine disposal timed out' });
  await vi.advanceTimersByTimeAsync(120001);
});
