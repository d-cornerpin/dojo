// An incoming picture has one writer: bytes saved through the store's `saveUpload` and a file posted
// to the one-shot upload route land in the same agent folder under the same name shape.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { uploadRouter } from '../routes/upload.js';
import { UPLOAD_DIR, saveUpload, type UploadedFile } from '../upload-store.js';

// Stubbed credentials so the Twilio inbound module can download media in tests.
vi.mock('../../twilio/auth.js', () => ({ isSmsEnabled: () => true, getTwilioCreds: () => ({ sid: 'AC1', token: 'tok-test' }) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

// Mounted the way the real gateway mounts it, so every request takes the route's real path.
const app = new Hono();
app.route('/api/upload', uploadRouter);

// 67-byte 1x1 PNG.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('an incoming file is saved by one writer', () => {
  it('saveUpload stores a picture in the agent folder under a timestamped, sanitized name', async () => {
    const saved = await saveUpload('agent-x', 'pic one.png', 'image/png', TINY_PNG);
    expect(saved).not.toBeNull();
    const file = saved!;
    expect(path.dirname(file.path)).toBe(path.join(UPLOAD_DIR, 'agent-x'));
    expect(path.basename(file.path)).toMatch(/^\d+_pic_one\.png$/);
    expect(file.category).toBe('image');
    expect(file.size).toBe(TINY_PNG.length);
    expect(fs.statSync(file.path).size).toBe(file.size);
    expect(file.fileId).toMatch(UUID);
  });

  it('two files with the same name saved in the same millisecond are both kept', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    try {
      const a = await saveUpload('agent-same', 'image.png', 'image/png', Buffer.from('first'));
      const b = await saveUpload('agent-same', 'image.png', 'image/png', Buffer.from('second'));
      expect(a!.path).not.toBe(b!.path);
      expect(fs.readFileSync(a!.path, 'utf8')).toBe('first');
      expect(fs.readFileSync(b!.path, 'utf8')).toBe('second');
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(path.join(UPLOAD_DIR, 'agent-same'), { recursive: true, force: true });
    }
  });

  it('saveUpload refuses an agent id that escapes the upload root and writes nothing', async () => {
    const saved = await saveUpload('../outside', 'pic.png', 'image/png', TINY_PNG);
    expect(saved).toBeNull();
    expect(fs.existsSync(path.join(UPLOAD_DIR, '..', 'outside'))).toBe(false);
  });

  it('the one-shot route still answers a posted PNG with one stored file', async () => {
    const form = new FormData();
    form.append('files', new File([TINY_PNG], 'note.png', { type: 'image/png' }));
    const res = await app.request('/api/upload/agent-route', { method: 'POST', body: form });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as { data: UploadedFile[] }).data;
    expect(data).toHaveLength(1);
    expect(path.basename(data[0].path)).toMatch(/^\d+_note\.png$/);
  });

  it('a picture sent by MMS is saved in the agent folder under the same name shape as the route', async () => {
    const { downloadMmsMedia } = await import('../../twilio/sms-inbound.js');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(TINY_PNG, { headers: { 'content-type': 'image/png' } })));
    const result = await downloadMmsMedia({
      messageSid: 'SM-mms-1', fromNumber: '+19095550100', toNumber: '+18085550100',
      body: '', numMedia: 1, mediaUrls: ['https://api.twilio.example/media/1'], mediaContentTypes: ['image/png'],
    }, 'agent-mms');
    expect(result.failedUrls).toEqual([]);
    expect(result.files).toHaveLength(1);
    const file = result.files[0];
    expect(path.dirname(file.path)).toBe(path.join(UPLOAD_DIR, 'agent-mms'));
    expect(path.basename(file.path)).toMatch(/^\d+_mms_1\.png$/);
    expect(file.category).toBe('image');
    expect(file.size).toBe(TINY_PNG.length);
    expect(fs.readFileSync(file.path).equals(TINY_PNG)).toBe(true);
  });
});
