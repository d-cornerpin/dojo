// A signed-in preview of an uploaded file may be cached only by the owner's own browser, never by a shared cache.

import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { uploadRouter } from '../routes/upload.js';

/** One file through the real doors: start, then its one piece. */
async function send(agentId: string, name: string, type: string, body: string | Uint8Array): Promise<Response> {
  const start = await uploadRouter.request(`/start/${agentId}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: name, mimeType: type, size: body.length }),
  });
  const { uploadId } = ((await start.json()) as { data: { uploadId: string } }).data;
  return uploadRouter.request(`/chunk/${agentId}/${uploadId}/0`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: body as BodyInit });
}

describe('an upload preview is kept only by the owner browser', () => {
  it('serves the preview with a private cache header', async () => {
    const up = await send('agent-1', 'photo.png', 'image/png', new Uint8Array([137, 80, 78, 71]));
    expect(up.status).toBe(200);
    const stored = ((await up.json()) as { data: { path: string } }).data.path;
    const res = await uploadRouter.request(`/file/agent-1/${path.basename(stored)}`);
    expect(res.status).toBe(200);
    const cache = res.headers.get('cache-control') ?? '';
    expect(cache).toContain('private');
    expect(cache).not.toContain('public');
  });
});
