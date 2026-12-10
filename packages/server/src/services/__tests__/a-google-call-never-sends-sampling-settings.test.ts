// A Google picture call never sends sampling, thinking or safety settings, whatever the work; tools only for web search.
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

  it('web search is the one tool, and only when asked', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    await dialGemini(googleCall({ description: "today's weather in Lisbon as a poster", web_search: true }));
    expect(lastBody(sent).tools).toEqual([{ googleSearch: {} }]);
    expect(lastBody(sent).generationConfig.imageConfig).toEqual({ aspectRatio: '1:1' });
  });
});
