// The helper is a program of its own: whatever happens to it, one call gets one true answer and the next call works.
import { afterEach, expect, it, vi } from 'vitest';
import { macWindow } from './mac-window.js';
import { MAIN } from './scratch-dojo.js';
const { mac, mode, ref, find, acts, asks, held, request, generation } = await macWindow('mac-helper');
const { macPermission, closeHelper } = await import('../../mac/helper.js');
const { notifyUserStop } = await import('../../stop-waiters.js');
const simulator = process.env.DOJO_TEST_SIMULATOR!;
afterEach(() => { vi.useRealTimers(); vi.stubEnv('DOJO_TEST_SIMULATOR', simulator); });

it('says where the owner allows it, and tells a permission that was taken back from one never given', async () => {
  mode('denied');
  expect(await mac('state')).toMatch(/^Error: macOS has not allowed.*Device Control and Data Access.*Accessibility.*\/setup\?step=3/);
  expect(asks().filter((q) => q.op === 'trust')).toEqual([]);   // macOS is never made to ask
  mode('ok');
  await mac('state');
  mode('denied');
  expect(await mac('state')).toMatch(/^Error: macOS took back.*Device Control and Data Access/);
});
it('a switch turned off and on while the helper runs is told truly, on the setup page too, and works again without a restart', async () => {
  const later = () => vi.setSystemTime(Date.now() + 3000);
  vi.useFakeTimers({ toFake: ['Date'] });
  await mac('state');
  for (const call of [() => mac('state', { app: 'Trips' }), () => mac('press', { key: 'tab', app: 'Trips' })]) {
    mode('switched-off'); later();
    expect(await macPermission()).toBe('denied');
    expect(await call()).toMatch(/^Error: macOS took back.*Device Control and Data Access/);
    mode('ok'); later();
    expect(await macPermission()).toBe('granted');
    expect(await call()).not.toContain('Error');
  }
});
it('a new helper is asked at most every two seconds, and one that agrees changes nothing', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  await mac('state');
  const life = generation();
  mode('closed');
  for (const wait of [3000, 0, 0]) { vi.setSystemTime(Date.now() + wait); expect(await mac('state')).toMatch(/^Error: No window/); }
  expect(asks().filter((q) => q.op === 'trust')).toEqual([expect.objectContaining({ prompt: false })]);
  expect(generation()).toBe(life);
});
it('ends in the middle of an act: it may have happened, and old IDs are gone', async () => {
  const view = await mac('state');
  mode('die');
  expect(await mac('type', { ref: ref(view, 'City'), text: 'x' })).toContain('It may have happened');
  mode('ok');
  expect(await mac('type', { ref: ref(view, 'City'), text: 'x' })).toMatch(/STALE[\s\S]*"City"/);
  expect(acts()).toEqual(['City']);
});
it.each(['broken', 'garbled', 'stranger'])('an answer that is %s ends the program, and the next call starts a new one', async (how) => {
  await mac('state');
  const life = generation();
  mode(how);
  expect(await mac('state')).toMatch(/^Error: The app did not answer in time/);
  expect(generation()).toBe(life + 1);
  mode('ok');
  expect(await mac('state')).toContain('"City"');
});
it('an act without an answer is given up on in time', async () => {
  const city = await find('City');
  mode('deaf');
  expect(await mac('type', { ref: city, text: 'x' })).toContain('It may have happened');
}, 15_000);
it.each([['answers the Stop', 'wait', 0], ['does not heed it', 'deaf', 1]])('Stop in the middle of a form: nothing follows, when the program %s', async (_what, how, ends) => {
  const view = await mac('state'), life = generation();
  mode(how);
  const work = mac('fill', { fields: ['City', 'Hotel'].map((n) => ({ ref: ref(view, n), text: 'x' })) });
  await vi.waitFor(() => expect(acts()).toContain('City'), { timeout: 5000 });
  const at = Date.now();
  notifyUserStop(MAIN);
  expect(await work).toMatch(/^Error: .*Stopped/);
  expect(Date.now() - at).toBeLessThan(3000);   // well before the time an act is given
  expect(acts()).toEqual(['City', 'cancel']);
  expect(generation()).toBe(life + ends);
});
it.each([['ends by itself', 'die', false], ['gives no answer in time', 'deaf', false], ['does not heed a Stop', 'deaf', true]])('no modifier stays down when the program %s in the middle of a shortcut', async (_what, how, stopped) => {
  mode(how);
  const work = mac('press', { key: 'cmd+shift+z' });
  await vi.waitFor(() => expect(held()).toContain('cmd+shift+z'), { timeout: 5000 });
  if (stopped) notifyUserStop(MAIN);
  expect(await work).toMatch(/^Error: .*may have happened/);
  expect(held().at(-1)).toBe('nothing');
  expect(asks().at(-1)).toMatchObject({ op: 'release' });
}, 15_000);
it('a look that ends without an answer lets go of nothing: the key held may be a person\'s', async () => {
  mode('garbled');
  await mac('state');
  expect(asks().map((q) => q.op)).toEqual(['read']);
});
it('a call that waits behind it is asked after the keys are let go', async () => {
  mode('die');
  const work = request('input', { key: 'cmd+k' }), next = request('apps');
  await expect(work).rejects.toThrow('may have happened');
  await next;
  expect(asks().map((q) => q.op)).toEqual(['input', 'release', 'apps']);
});
it('tells the setup page whether macOS allows it, and asks the owner only when told to', async () => {
  expect(await macPermission()).toBe('granted');
  mode('denied');
  expect(await macPermission(true)).toBe('denied');
  expect(asks().map((q) => q.prompt)).toEqual([false, true]);
  vi.stubEnv('DOJO_TEST_SIMULATOR', '/nowhere/at-all');
  closeHelper();
  expect(await macPermission()).toBe('unknown');
});
it('two callers at once each get their own answer', async () => {
  mode('slow');
  const look = mac('state');
  await vi.waitFor(() => expect(asks()).toHaveLength(1), { timeout: 5000 });
  expect((await request('apps')).apps).toHaveLength(2);
  expect(await look).toContain('"City"');
});
it('goes after ten idle minutes, and the next call starts it again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await request('apps');
  const life = generation();
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 1);
  vi.useRealTimers();
  expect(generation()).toBe(life + 1);
  expect(await mac('state')).toContain('"City"');
});
