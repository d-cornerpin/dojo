import { describe, it, expect, vi, afterEach } from 'vitest';
import { windowPicture } from '../lib/api';

afterEach(() => { vi.unstubAllGlobals(); });

describe('the window picture call answers a blob or the refusal', () => {
  it('a PNG answer gives the blob', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['x'], { type: 'image/png' }), { status: 200 })));
    const result = await windowPicture(7);
    expect(result.ok).toBe(true);
    expect(result.ok && result.blob).toBeInstanceOf(Blob);
  });

  it("a refusal answer gives the server's plain words", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'No such window.' }), { status: 409 })));
    expect(await windowPicture(7)).toEqual({ ok: false, error: 'No such window.' });
  });

  it('posts the window number as JSON to the window-picture route', async () => {
    const fetchMock = vi.fn(async () => new Response(new Blob(['x'], { type: 'image/png' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await windowPicture(7);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url.endsWith('/upload/window-picture')).toBe(true);
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"windowId":7}');
  });
});