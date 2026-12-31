import { expect, it, vi } from 'vitest';
vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
import { setUpVoice, askedOfPhonon, saidByMac } from './helpers/stand-in-voice.js';
import { isPhononLoaded, loadPhonon, synthesizeOnce, stopPhonon } from '../tts-service.js';

it('rests after preload and after the last of 200 sentences', async () => {
  setUpVoice();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await loadPhonon();
    await vi.advanceTimersByTimeAsync(89999);
    expect(isPhononLoaded()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(isPhononLoaded()).toBe(false);
    for (let i = 0; i < 200; i++) {
      const speech = synthesizeOnce('sentence ' + i);
      await Promise.resolve();
      await speech;
      await vi.advanceTimersByTimeAsync(89999);
      expect(isPhononLoaded()).toBe(true);
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(isPhononLoaded()).toBe(false);
    expect(askedOfPhonon().map(s => s.text)).toEqual(Array.from({ length: 200 }, (_, i) => 'sentence ' + i));
    expect(saidByMac()).toEqual([]);
  } finally {
    stopPhonon();
    vi.useRealTimers();
  }
}, 30000);
