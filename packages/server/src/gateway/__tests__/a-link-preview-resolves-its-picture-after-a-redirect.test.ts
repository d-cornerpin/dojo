// A link card's picture given as a relative address belongs to the page reached, not the one first asked for.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../agent/net-guard.js', () => ({ assertPublicHttpTarget: async () => undefined }));

import { systemRouter } from '../routes/system.js';

afterEach(() => { vi.unstubAllGlobals(); });

describe('link preview after a redirect', () => {
  it('takes the picture from the host the redirect led to', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url) === 'https://example.com/a'
      ? new Response(null, { status: 302, headers: { location: 'https://www.example.org/page/' } })
      : new Response('<meta property="og:image" content="card.png">', { status: 200 })));

    const res = await systemRouter.request('/og-preview?url=https%3A%2F%2Fexample.com%2Fa');
    const body = await res.json() as { data: { image: string } };
    expect(body.data.image).toBe('https://www.example.org/page/card.png');
  });
});
