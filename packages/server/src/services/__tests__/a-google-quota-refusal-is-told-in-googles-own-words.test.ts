// A Google 429 is told as a quota or billing refusal with Google's own words, never as a guess about the key's tier.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { scriptFetch, googleCall } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

const refusal = (message: string): Response =>
  new Response(JSON.stringify({ error: { code: 429, message, status: 'RESOURCE_EXHAUSTED' } }), { status: 429 });

describe('a google quota refusal is told in google\'s own words', () => {
  it.each([
    'You exceeded your current quota, please check your plan and billing details.',
    'Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing.',
    'Resource has been exhausted (e.g. check quota).',
  ])('%s', async (words) => {
    scriptFetch(() => refusal(words));
    const r = await dialGemini(googleCall({ description: 'a fox' }));
    expect(r).toEqual({ failure: 'Google refused for quota or billing (a rate or quota limit reached, prepaid credit used up, or billing not set up '
      + `for the key's project); its words: "${words}". Check billing in Google AI Studio, or try again later.` });
  });

  it('the key never comes back in the words', async () => {
    scriptFetch(() => refusal('Quota exceeded for key test-key.'));
    const r = await dialGemini(googleCall({ description: 'a fox' }));
    expect('failure' in r && r.failure).toContain('Quota exceeded for key [key].');
  });
});
