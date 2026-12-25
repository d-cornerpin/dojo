// A page far larger than anyone reads is taken no further than a cap, so it cannot fill the server's memory;
// web_fetch says it cut the page.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../net-guard.js', () => ({ assertPublicHttpTarget: async () => undefined, NetGuardError: class extends Error {} }));
vi.mock('../permissions.js', () => ({ checkPermission: () => ({ allowed: true }) }));
vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig() as object), isPrimaryAgent: () => false }));

import { webFetch } from '../web-tools.js';
import { systemRouter } from '../../gateway/routes/system.js';

afterEach(() => { vi.unstubAllGlobals(); });

/** A text page of `megabytes` served a megabyte at a time; `served` says how far it was read. */
function endlessPage(megabytes: number, head = ''): { served: () => number } {
  let served = 0;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
    pull(c) {
      if (served === megabytes) return c.close();
      c.enqueue(new TextEncoder().encode((served++ === 0 ? head : '') + 'a'.repeat(1024 * 1024)));
    },
  }), { status: 200, headers: { 'content-type': 'text/plain' } })));
  return { served: () => served };
}

describe('a huge page', () => {
  it('web_fetch stops at the cap and says so', async () => {
    const page = endlessPage(200);
    const out = await webFetch('helper', { url: 'https://example.com/export.txt', maxTokens: 100 });
    expect(out).toContain('the page is larger than 5 MB; only that first part was read');
    expect(page.served()).toBeLessThan(10);
  });

  it('the link preview stops at its smaller cap and still reads the tags at the top', async () => {
    const page = endlessPage(200, '<title>Big page</title>');
    const res = await systemRouter.request('/og-preview?url=https%3A%2F%2Fexample.com%2Fbig');
    expect((await res.json() as { data: { title: string } }).data.title).toBe('Big page');
    expect(page.served()).toBeLessThan(5);
  });
});
