// The upload caps live in @dojo/shared so the route and the dashboard agree; /start/:agentId refuses a
// declared size over the shared per-file cap, with an error naming the cap in GB.

import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { UPLOAD_FILE_CAP_BYTES } from '@dojo/shared';
import { uploadRouter } from '../routes/upload.js';

// Mounted the way the real gateway mounts it, so every request takes the route's real path.
const app = new Hono();
app.route('/api/upload', uploadRouter);

describe('an upload over the shared file cap is refused', () => {
  it('a declared size one byte over the shared file cap is refused with 400 naming 1GB', async () => {
    const res = await app.request('/api/upload/start/agent-x', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'big.bin', size: UPLOAD_FILE_CAP_BYTES + 1 }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error?: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain('1GB');
  });
});
