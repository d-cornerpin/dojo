// An upscale sends only the pictures, no words and no shape, at 2K unless a size is asked, and keeps every result.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { PNG, fixture, scriptFetch, googleAnswer, googleCall, lastBody } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

describe('an upscale sends no words and no shape', () => {
  it('three pictures in, three pictures back', async () => {
    const out = { mimeType: 'image/png', bytes: PNG };
    const sent = scriptFetch(() => googleAnswer([out, out, out]));
    const r = await dialGemini(googleCall({
      description: 'upscale', task: 'upscale', aspect_ratio: '16:9', inputs: [fixture('1.png'), fixture('2.png'), fixture('3.png')],
    }));
    const parts = lastBody(sent).contents[0].parts;
    expect(parts).toHaveLength(3);
    expect(parts.every((p) => 'inlineData' in p)).toBe(true);
    expect(lastBody(sent).generationConfig.imageConfig).toEqual({ imageSize: '2K', task: 'UPSCALE' });
    expect('parts' in r && r.parts).toHaveLength(3);
  });

  it('a size asked is the size sent', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    await dialGemini(googleCall({ description: 'upscale', task: 'upscale', size: '4K', inputs: [fixture('1.png')] }));
    expect(lastBody(sent).generationConfig.imageConfig).toEqual({ imageSize: '4K', task: 'UPSCALE' });
  });
});
