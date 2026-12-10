// Effort reaches Google as a thinking level: low and high only, on a model that has the control, never for an upscale.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { PNG, fixture, scriptFetch, googleAnswer, googleCall, lastBody } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

describe('the effort reaches google as a thinking level', () => {
  it('effort sets the thinking level where the model has the control, and never for an upscale', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    const level = async (args: Record<string, unknown>, apiModelId = 'gemini-nano-banana-3') => {
      await dialGemini({ ...googleCall({ description: 'this screenshot as a layered SVG', ...args }), apiModelId });
      return (lastBody(sent).generationConfig as { thinkingConfig?: { thinkingLevel: string } }).thinkingConfig?.thinkingLevel;
    };
    expect(await level({ format: 'svg', effort: 'low' })).toBe('MINIMAL');
    expect(await level({ format: 'svg' })).toBeUndefined();
    expect(await level({ format: 'svg', effort: 'normal' })).toBeUndefined();
    expect(await level({ format: 'svg', effort: 'high' })).toBe('HIGH');
    expect(await level({ effort: 'high' }, 'gemini-9-flash-image')).toBeUndefined();
    expect(await level({ task: 'upscale', effort: 'high', inputs: [fixture('1.png')] })).toBeUndefined();
  });
});
