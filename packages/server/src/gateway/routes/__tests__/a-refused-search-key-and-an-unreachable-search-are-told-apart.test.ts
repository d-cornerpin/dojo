// The search key check says whether Brave refused the key, was too busy or could not be asked.
import { it, expect, vi, afterEach } from 'vitest';
import { configRouter } from '../config.js';

const check = async (answer: () => Promise<Response>) => {
  vi.stubGlobal('fetch', answer);
  const res = await configRouter.request('/search/validate', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'brave', apiKey: 'k' }),
  });
  return res.json();
};
afterEach(() => { vi.unstubAllGlobals(); });

it('says which it was', async () => {
  const away = { ok: false, error: 'Brave could not be reached. Try again.' };
  expect(await check(async () => new Response('{}', { status: 200 }))).toEqual({ ok: true, data: { valid: true } });
  expect(await check(async () => new Response('', { status: 422 }))).toEqual({ ok: false, error: 'That key did not work. Check it and try again.' });
  expect(await check(async () => new Response('', { status: 429 }))).toEqual({ ok: false, error: 'Brave is getting too many requests, so the key was not checked. Try again in a minute.' });
  expect(await check(async () => new Response('', { status: 503 }))).toEqual(away);
  expect(await check(async () => { throw new TypeError('fetch failed'); })).toEqual(away);
});
