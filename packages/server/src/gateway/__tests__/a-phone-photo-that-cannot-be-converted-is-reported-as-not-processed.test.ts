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
    const start = await app.request(`/api/upload/start/${agentId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: name, mimeType: type, size: bytes.length }),
    });
    const { uploadId } = ((await start.json()) as { data: { uploadId: string } }).data;
    const res = await app.request(`/api/upload/chunk/${agentId}/${uploadId}/0`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes as unknown as BodyInit });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: UploadedFile }).data;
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
