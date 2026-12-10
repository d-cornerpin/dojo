// A size in pixels goes to Google as the size itself, with no shape beside it (Google refuses the pair).
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { jpeg, scriptFetch, googleAnswer, googleCall, lastBody } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

describe('a size in pixels is sent without a shape', () => {
  it('1200x800', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/jpeg', bytes: jpeg(1200, 800) }]));
    const r = await dialGemini(googleCall({ description: 'a wide banner', size: '1200x800' }));
    expect(lastBody(sent).generationConfig.imageConfig).toEqual({ imageSize: '1200x800' });
    expect('parts' in r && r.parts.map((p) => p.mimeType)).toEqual(['image/jpeg']);
  });
});
