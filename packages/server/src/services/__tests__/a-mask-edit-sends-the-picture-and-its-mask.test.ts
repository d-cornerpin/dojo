// A mask edit sends the one picture as the base and the mask after it, and no size or shape: the result keeps the picture's.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { PNG, fixture, scriptFetch, googleAnswer, googleCall, lastBody } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

describe('a mask edit sends the picture and its mask', () => {
  it('marks the base and the mask, and leaves size and shape to the picture', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    await dialGemini(googleCall({
      description: 'make the sky stormy', inputs: [fixture('street.jpg')], mask: fixture('sky-mask.png'), size: '2K', aspect_ratio: '16:9',
    }));
    const data = PNG.toString('base64');
    expect(lastBody(sent).contents[0].parts).toEqual([
      { inlineData: { mimeType: 'image/jpeg', data }, imageMetadata: { referenceType: 'BASE_IMAGE' } },
      { inlineData: { mimeType: 'image/png', data }, imageMetadata: { referenceType: 'MASK' } },
      { text: 'make the sky stormy' },
    ]);
    expect(lastBody(sent).generationConfig.imageConfig).toEqual({});
  });
});
