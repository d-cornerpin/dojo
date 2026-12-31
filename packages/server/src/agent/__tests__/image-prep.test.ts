// v2.3.18 — image-prep tests. Covers the cheap, deterministic paths
// (under-budget passthrough, missing file, formatBytes). The actual resize
// path depends on /usr/bin/sips and a real over-budget JPEG; that's
// validated in prod use rather than here, since synthesizing a >3.7MB
// JPEG of noise inside a test is more apparatus than the boundary deserves.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareImageForModel, formatBytes, SAFE_RAW_BYTES } from '../image-prep.js';

// 67-byte 1x1 transparent PNG — same fixture inject-attachments uses.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'image-prep-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('prepareImageForModel', () => {
  it('passes through a small image under the size budget', async () => {
    const p = path.join(tmpDir, 'tiny.png');
    fs.writeFileSync(p, TINY_PNG);
    const result = await prepareImageForModel(p, 'image/png');
    expect(result).not.toBeNull();
    expect(result!.freshlyResized).toBe(false);
    expect(result!.mediaType).toBe('image/png');
    expect(result!.data.length).toBe(TINY_PNG.length);
    expect(result!.originalSize).toBeLessThan(SAFE_RAW_BYTES);
  });

  it('normalizes unusual media types to canonical strings', async () => {
    const p = path.join(tmpDir, 'tiny.jpg');
    fs.writeFileSync(p, TINY_PNG); // bytes are PNG but the media type lookup is what we check
    const result = await prepareImageForModel(p, 'image/JPG');
    expect(result!.mediaType).toBe('image/jpeg');
  });

  it('a picture of a type the models do not take is converted, never relabelled', async () => {
    const png = path.join(tmpDir, 'tiny.png');
    fs.writeFileSync(png, TINY_PNG);
    const tiff = path.join(tmpDir, 'small.tiff');
    execFileSync('/usr/bin/sips', ['-s', 'format', 'tiff', png, '--out', tiff], { stdio: 'pipe' });
    const result = await prepareImageForModel(tiff, 'image/tiff');
    expect(result).not.toBeNull();
    expect(result!.mediaType).toBe('image/jpeg');
    expect(result!.data[0]).toBe(0xff);
    expect(result!.data[1]).toBe(0xd8);
    expect(fs.readdirSync(tmpDir).sort(), 'the smaller copy is not written beside the picture').toEqual(['small.tiff', 'tiny.png']);
  });

  it('returns null when the source file does not exist', async () => {
    const result = await prepareImageForModel(path.join(tmpDir, 'nope.jpg'), 'image/jpeg');
    expect(result).toBeNull();
  });
});

describe('formatBytes', () => {
  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
  });

  it('formats kilobytes (no decimal — phone-photo scale)', () => {
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(786 * 1024)).toBe('786 KB');
  });

  it('formats megabytes with one decimal (matches user-visible note)', () => {
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(8.2 * 1024 * 1024)).toBe('8.2 MB');
  });
});
