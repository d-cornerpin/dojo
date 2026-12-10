// A Google picture call never sends sampling or safety settings, whatever the work; a thinking level only for effort low
// or high, on a model that has the control, never for an upscale; tools only for web search.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { PNG, fixture, scriptFetch, googleAnswer, googleCall, lastBody } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

const NEVER = ['temperature', 'topP', 'topK', 'seed', 'maxOutputTokens', 'candidateCount', 'functionDeclarations',
  'systemInstruction', 'thinkingConfig', 'safetySettings'];

describe('a google call never sends sampling settings', () => {
  it.each([
    { description: 'a fox', size: '4K', aspect_ratio: '21:9' },
    { description: 'a logo', format: 'svg', transparent: true },
    { description: 'upscale', task: 'upscale', inputs: ['photo.png'] },
    { description: 'the poster', task: 'layers', inputs: ['photo.png'] },
  ])('%j', async (args) => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    await dialGemini(googleCall({ ...args, inputs: args.inputs?.map((n) => fixture(n)) }));
    const body = JSON.stringify(lastBody(sent));
    for (const name of NEVER) expect(body).not.toContain(`"${name}"`);
    expect(lastBody(sent).tools).toBeUndefined();
  });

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

  it('web search is the one tool, and only when asked', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    await dialGemini(googleCall({ description: "today's weather in Lisbon as a poster", web_search: true }));
    expect(lastBody(sent).tools).toEqual([{ googleSearch: {} }]);
    expect(lastBody(sent).generationConfig.imageConfig).toEqual({ aspectRatio: '1:1' });
  });
});
