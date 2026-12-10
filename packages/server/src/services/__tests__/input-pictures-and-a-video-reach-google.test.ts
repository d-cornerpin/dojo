// Input pictures go to Google inline with their own types, a video goes up through the Files API first, a YouTube
// link is a file part, and the key rides only in its header.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { dialGemini } from '../image-gemini.js';
import { PNG, GOOGLE, fixture, scriptFetch, json, googleAnswer, googleCall, lastBody } from './scripted-picture-provider.js';

afterEach(() => vi.unstubAllGlobals());

describe('input pictures and a video reach google', () => {
  it('sends two pictures inline, uploads the video and waits for it, and passes the YouTube link', async () => {
    const [a, b, clip] = [fixture('a.png'), fixture('b.jpg'), fixture('clip.mp4', 'video-bytes')];
    const file = { name: 'files/f1', uri: `${GOOGLE}/v1beta/files/f1` };
    const sent = scriptFetch((url) =>
      url.endsWith('/upload/v1beta/files') ? json({}, { 'x-goog-upload-url': 'https://upload.example.test/u1' })
      : url === 'https://upload.example.test/u1' ? json({ file: { ...file, state: 'PROCESSING' } })
      : url.endsWith('/v1beta/files/f1') ? json({ ...file, state: 'ACTIVE' })
      : googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));

    const r = await dialGemini(googleCall({ description: 'a poster from these', inputs: [a, b, clip], youtube_link: 'https://youtu.be/abc' }));

    expect(sent.map((s) => s.url)).toEqual([`${GOOGLE}/upload/v1beta/files`, 'https://upload.example.test/u1',
      `${GOOGLE}/v1beta/files/f1`, `${GOOGLE}/v1beta/models/gemini-nano-banana-3:generateContent`]);
    expect(sent[0].headers).toMatchObject({ 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': '11', 'X-Goog-Upload-Header-Content-Type': 'video/mp4' });
    expect(sent[0].body).toEqual({ file: { display_name: 'clip.mp4' } });
    expect(sent[1].headers).toMatchObject({ 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' });
    const data = PNG.toString('base64');
    expect(lastBody(sent).contents[0].parts).toEqual([
      { inlineData: { mimeType: 'image/png', data } },
      { inlineData: { mimeType: 'image/jpeg', data } },
      { fileData: { mimeType: 'video/mp4', fileUri: file.uri } },
      { fileData: { fileUri: 'https://youtu.be/abc' } },
      { text: 'a poster from these' },
    ]);
    expect(lastBody(sent).generationConfig.imageConfig).toEqual({});   // working from inputs keeps their shape
    for (const s of sent) {
      expect(s.url).not.toContain('test-key');
      expect(s.headers.Authorization).toBeUndefined();
    }
    expect(sent.filter((s) => s.headers['x-goog-api-key'] === 'test-key')).toHaveLength(3);
    expect(r).toMatchObject({ parts: [{ mimeType: 'image/png' }], declined: null });
  });
});
