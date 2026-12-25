// A big file takes the chunked path and a small one the one-shot path; the message lists both as attached.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { uploadFiles } from '../lib/api';

const info = (filename: string) => ({ fileId: filename, filename });
const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });

afterEach(() => { vi.unstubAllGlobals(); });

describe('files attached together', () => {
  it('come back in the order they were attached, whatever their size', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/upload/start/')) return json({ uploadId: 'u1' });
      if (url.includes('/upload/chunk/')) return json({});
      if (url.includes('/upload/finish/')) return json(info('big'));
      return json((init?.body as FormData).getAll('files').map((f) => info((f as File).name)));
    }));
    const big = new File([new Uint8Array(26 * 1024 * 1024)], 'big');
    const result = await uploadFiles('a', [new File(['x'], 'first'), big, new File(['y'], 'last')]);
    expect(result.ok && result.data.map((f) => f.filename)).toEqual(['first', 'big', 'last']);
  });
});
