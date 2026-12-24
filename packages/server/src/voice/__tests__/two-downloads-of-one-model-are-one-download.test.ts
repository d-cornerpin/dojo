// A model asked for twice at once (the Download button while voice mode opens) is fetched once, and it counts
// as installed only when it is whole.
import fs from 'node:fs';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { ensureWhisperModel, isWhisperInstalled, whisperPath } from '../model-manager.js';

afterEach(() => { vi.unstubAllGlobals(); fs.rmSync(whisperPath('base.en'), { force: true }); });

describe('two downloads of one model', () => {
  it('are one download that both wait for', async () => {
    let asked = 0;
    let finish = (): void => {};
    vi.stubGlobal('fetch', async () => {
      asked++;
      return new Response(new ReadableStream({
        start(c) { c.enqueue(new Uint8Array(3000)); finish = () => { c.enqueue(new Uint8Array(7000)); c.close(); }; },
      }));
    });
    const first = ensureWhisperModel('base.en');
    await vi.waitFor(() => expect(asked).toBe(1));
    const second = ensureWhisperModel('base.en');
    await new Promise((r) => setTimeout(r, 20));
    expect(isWhisperInstalled('base.en')).toBe(false);
    finish();
    await Promise.all([first, second]);
    expect(asked).toBe(1);
    expect(fs.statSync(whisperPath('base.en')).size).toBe(10_000);
  });
});
