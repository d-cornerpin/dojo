// A signed-in preview of an uploaded file may be cached only by the owner's own browser, never by a shared cache.

import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { uploadRouter } from '../routes/upload.js';

describe('an upload preview is kept only by the owner browser', () => {
  it('serves the preview with a private cache header', async () => {
    const f = new FormData();
    f.append('files', new File([new Uint8Array([137, 80, 78, 71])], 'photo.png', { type: 'image/png' }));
    const up = await uploadRouter.request('/agent-1', { method: 'POST', body: f });
    expect(up.status).toBe(200);
    const stored = ((await up.json()) as { data: Array<{ path: string }> }).data[0].path;
    const res = await uploadRouter.request(`/file/agent-1/${path.basename(stored)}`);
    expect(res.status).toBe(200);
    const cache = res.headers.get('cache-control') ?? '';
    expect(cache).toContain('private');
    expect(cache).not.toContain('public');
  });
});
