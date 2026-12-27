// The helper's browser asks for itself where a page may go, also when the call was let through before it.
import { afterEach, expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';
import { HELPER } from './scratch-dojo.js';

let asked = 0;
const { address } = await browserPages({ '/inside': (_req, res) => { asked++; res.end('inside'); } });
const { closeLive, executeLive, withBrowserCall } = await import('../../browser/live.js');
const open = async () => (await withBrowserCall(HELPER, 'c', async () =>
  ({ name: 'web_browse', toolCallId: 'c', ...(await executeLive(HELPER, { action: 'navigate', url: address('/inside') }, false)) }))).content;
afterEach(() => closeLive(HELPER));

it('opens no address of the home network', async () => {
  expect(await open()).toContain('permissions or not public');
  expect(asked).toBe(0);
});

it('opens no public site outside its own list', async () => {
  const network = vi.spyOn(await import('../../net-guard.js'), 'assertPublicHttpTarget').mockResolvedValue(undefined as never);
  try {
    expect(await open()).toContain('outside the helper’s permissions');
    expect(asked).toBe(0);
  } finally { network.mockRestore(); }
});
