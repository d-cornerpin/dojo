// An iPhone photo (HEIC) dropped into the dashboard chat must reach the model as a picture:
// the upload route converts it to a JPEG where it lands, by type or (when none came) by name.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { Hono } from 'hono';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uploadRouter } from '../routes/upload.js';
import { type UploadedFile } from '../upload-store.js';

// Mounted the way the real gateway mounts it, so every request takes the route's real path.
const app = new Hono();
app.route('/api/upload', uploadRouter);

// 67-byte 1x1 PNG; the set-up turns it into a real HEIC with sips, so this runs only on a Mac.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const describeOnMac = process.platform === 'darwin' ? describe : describe.skip;

describeOnMac('an iPhone photo uploaded on the dashboard is a picture', () => {
  let tmpDir: string;
  let heicBytes: Buffer;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'upload-heic-'));
    const png = path.join(tmpDir, 'tiny.png');
    fs.writeFileSync(png, TINY_PNG);
    const heic = path.join(tmpDir, 'photo.heic');
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', png, '--out', heic], { stdio: 'pipe' });
    heicBytes = fs.readFileSync(heic);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function upload(name: string, type: string, agentId: string): Promise<UploadedFile> {
    const start = await app.request(`/api/upload/start/${agentId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: name, mimeType: type, size: heicBytes.length }),
    });
    const { uploadId } = ((await start.json()) as { data: { uploadId: string } }).data;
    const res = await app.request(`/api/upload/chunk/${agentId}/${uploadId}/0`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: heicBytes as unknown as BodyInit });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: UploadedFile }).data;
  }

  function expectStoredAsJpeg(file: UploadedFile): void {
    expect(file.category).toBe('image');
    expect(file.mimeType).toBe('image/jpeg');
    expect(file.path.endsWith('.jpg')).toBe(true);
    expect(fs.existsSync(file.path)).toBe(true);
    expect(file.size).toBe(fs.statSync(file.path).size);
    expect(fs.readdirSync(path.dirname(file.path)).filter((f) => f.endsWith('.heic'))).toEqual([]);
  }

  it('a photo.heic sent as image/heic is stored as a JPEG on disk', async () => {
    expectStoredAsJpeg(await upload('photo.heic', 'image/heic', 'agent-heic'));
  });

  it('an x.heic sent with an empty type is converted the same way', async () => {
    expectStoredAsJpeg(await upload('x.heic', '', 'agent-heic-no-type'));
  });
});
