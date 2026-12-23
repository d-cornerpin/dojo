// The local voice is computed in its own process, so the server's event loop never waits for it: during a phone call
// the outgoing audio goes out on timers. This drives synthesizeOnce with a real child process.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { saidByMac, samplesOf, setUpVoice } from './helpers/stand-in-voice.js';

vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));

const { synthesizeOnce, stopPhonon } = await import('../tts-service.js');

beforeAll(() => setUpVoice());
afterAll(() => stopPhonon());

const soundOf = async (text: string): Promise<number[]> => Array.from((await synthesizeOnce(text)).pcm);
const expected = (text: string): number[] => Array.from(Float32Array.from(samplesOf(text)));

describe('the server keeps running while the local voice is computed', () => {
  it('keeps its 20 ms ticks alive through a 400 ms sentence', async () => {
    const gaps: number[] = [];
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      gaps.push(now - last);
      last = now;
    }, 20);
    const out = await synthesizeOnce('hello slowly');
    clearInterval(timer);
    expect(Array.from(out.pcm)).toEqual(expected('hello slowly'));
    expect(out.sampleRate).toBe(24000);
    // A frozen event loop fires no ticks at all, so without this floor the gap check could pass vacuously.
    expect(gaps.length).toBeGreaterThanOrEqual(10);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(150);
  });

  it('answers two texts asked together, each with its own samples', async () => {
    const [a, b] = await Promise.all([soundOf('alpha'), soundOf('bravo')]);
    expect(a).toEqual(expected('alpha'));
    expect(b).toEqual(expected('bravo'));
  });

  it('a sentence it refuses is spoken by the Mac, and the next one by the local voice', async () => {
    expect(await soundOf('refused')).toEqual([0, 0, 0]);
    expect(saidByMac()).toEqual(['refused']);
    expect(await soundOf('after')).toEqual(expected('after'));
  });

  it('a sentence it dies on is still heard, and the next one starts it again', async () => {
    expect(await soundOf('please die now')).toEqual([0, 0, 0]);
    expect(saidByMac()).toEqual(['refused', 'please die now']);
    expect(await soundOf('fresh')).toEqual(expected('fresh'));
  });
});
