// The voice list the provider refuses or never answers is told in plain words, and is not a server fault.

import { describe, it, expect, vi } from 'vitest';

const listHumeVoices = vi.fn();
vi.mock('../hume-engine.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isHumeConfigured: () => true,
  listHumeVoices: () => listHumeVoices(),
}));

const { voiceRouter } = await import('../voice-routes.js');

describe('a failed Hume voice list', () => {
  it.each([
    [{ statusCode: 401 }, 'Hume rejected the API key'],
    [{ statusCode: 404 }, 'Hume did not send its voice list (it answered 404)'],
    [{ statusCode: 503 }, 'answered 503). Try again later'],
    [{}, 'Hume did not answer'],
  ])('answers %o in plain words', async (extra, words) => {
    listHumeVoices.mockRejectedValueOnce(Object.assign(new Error('Status code: 404'), extra));
    const res = await voiceRouter.request('/hume/voices');
    expect(res.status).toBe(422);
    expect((await res.json() as { error: string }).error).toContain(words);
  });
});
