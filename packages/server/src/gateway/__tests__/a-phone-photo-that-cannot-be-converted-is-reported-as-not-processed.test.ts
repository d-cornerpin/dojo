// A phone photo whose conversion fails is still answered as an image, so the runtime can tell the
// user it was not processed; any other upload keeps the category it came with.

import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import fs from 'node:fs';
import { uploadRouter } from '../routes/upload.js';
import { type UploadedFile } from '../upload-store.js';

// Mounted the way the real gateway mounts it, so every request takes the route's real path.
const app = new Hono();
app.route('/api/upload', uploadRouter);

describe('a phone photo that cannot be converted is reported as not processed', () => {
  async function upload(name: string, type: string, bytes: Buffer, agentId: string): Promise<UploadedFile> {
    const form = new FormData();
    form.append('files', new File([bytes], name, { type }));
    const res = await app.request(`/api/upload/${agentId}`, { method: 'POST', body: form });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: UploadedFile[] }).data[0];
  }

  it('a photo sips cannot read comes back as an image at a path that exists', async () => {
    const file = await upload('broken.heic', 'image/heic', Buffer.from('not a picture'), 'agent-broken-heic');
    expect(file.category).toBe('image');
    expect(file.mimeType).toBe('image/heic');
    expect(fs.existsSync(file.path)).toBe(true);
  });

  it('a plain text file keeps the category it came with', async () => {
    const file = await upload('notes.txt', 'text/plain', Buffer.from('hello'), 'agent-notes');
    expect(file.category).toBe('text');
  });
});
