// Every file goes in raw pieces, one file after another; the message lists them as attached.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { uploadFiles } from '../lib/api';

const metadata = (init?: RequestInit) => JSON.parse(typeof init?.body === 'string' ? init.body : decodeURIComponent(new Headers(init?.headers).get('X-Dojo-File')!));
const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });

afterEach(() => { vi.unstubAllGlobals(); });

describe('files attached together', () => {
  it('go one after another in raw pieces and come back in the order they were attached, whatever their size', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const [, , , step, , id] = url.split('/');
      calls.push(init?.body instanceof Blob ? `${step} ${init.body.size}` : step);
      const name = step === 'start' ? (metadata(init) as { filename: string }).filename : id;
      return json({ uploadId: name, fileId: name, filename: name });
    }));
    const big = new File([new Uint8Array(25 * 1024 * 1024 + 5)], 'big');
    const result = await uploadFiles('a', [new File(['x'], 'first'), big, new File([], 'last')]);
    expect(result.ok && result.data.map((f) => f.filename)).toEqual(['first', 'big', 'last']);
    expect(calls).toEqual(['start 1', 'start', `chunk ${25 * 1024 * 1024}`, 'chunk 5', 'start 0']);
  });

  it('that already arrived are not sent again when the message is sent again after a later one failed', async () => {
    const started: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/start/')) {
        const { filename } = metadata(init) as { filename: string };
        started.push(filename);
        if (started.length === 2) throw new TypeError('network');
        return json({ uploadId: filename, fileId: filename, filename });
      }
      const name = url.split('/')[5];
      return json({ fileId: name, filename: name });
    }));
    const files = [new File(['x'], 'one'), new File(['y'], 'two')];
    expect((await uploadFiles('a', files)).ok).toBe(false);
    const again = await uploadFiles('a', files);
    expect(again.ok && again.data.map((f) => f.filename)).toEqual(['one', 'two']);
    expect(started).toEqual(['one', 'two', 'two']);
    await uploadFiles('b', files);
    expect(started.slice(3)).toEqual(['one', 'two']);
  });
});
