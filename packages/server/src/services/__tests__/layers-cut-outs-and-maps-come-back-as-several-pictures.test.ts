// Layers, cut-outs and maps are asked in words with their background setting, and every picture Google returns
// comes back in order; its thinking pictures do not.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { PNG, fixture, scriptFetch, json, googleCall, lastBody } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

const data = PNG.toString('base64');

describe('layers, cut-outs and maps come back as several pictures', () => {
  it.each([
    ['layers', 'the poster', 'Split this picture into separate full-size layers', 'TRANSPARENT'],
    ['cut_out', 'the cup and the plate', 'Cut each of these objects out of the picture', 'TRANSPARENT'],
    ['map', 'depth map', 'Make this map of the picture, at the same size as the picture', undefined],
  ])('%s', async (task, description, words, background) => {
    const sent = scriptFetch(() => json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { thought: true, inlineData: { mimeType: 'image/png', data } },
      { text: 'Here they are.' },
      { inlineData: { mimeType: 'image/png', data } },
      { inlineData: { mimeType: 'image/png', data } },
    ] } }] }));
    const r = await dialGemini(googleCall({ description, task, inputs: [fixture('photo.png')] }));
    const text = String(lastBody(sent).contents[0].parts[1].text);
    expect(text.startsWith(words)).toBe(true);
    expect(text.endsWith(description)).toBe(true);
    expect(lastBody(sent).generationConfig.imageConfig).toEqual(background ? { background } : {});
    expect(r).toMatchObject({ words: 'Here they are.', declined: null });
    expect('parts' in r && r.parts.map((p) => p.mimeType)).toEqual(['image/png', 'image/png']);
  });
});
