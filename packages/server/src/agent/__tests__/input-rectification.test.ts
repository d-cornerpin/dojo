// error-handling-spec Phase 4 — input rectification framework tests.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  rectifyAttachment,
  type AttachmentInput,
} from '../input-rectification.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'input-rect-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function mkImage(filename = 'tiny.png'): AttachmentInput {
  const p = path.join(tmpDir, filename);
  fs.writeFileSync(p, TINY_PNG);
  return {
    fileId: 'f1',
    filename,
    mimeType: 'image/png',
    size: TINY_PNG.length,
    path: p,
    category: 'image',
  };
}

describe('rectifyAttachment — image branch (lifts v2.3.18 behavior)', () => {
  it('passes a tiny PNG through (under budget passthrough)', async () => {
    const att = mkImage();
    const result = await rectifyAttachment(att);
    expect(result).not.toBeNull();
    expect(result!.data).toBeDefined();
    expect(result!.mediaType).toBe('image/png');
    // No fresh resize on under-budget passthrough.
    expect(result!.freshlyApplied).toBe(false);
    expect(result!.agentNote).toBeUndefined();
  });

  it('returns null for non-image attachments (no rectifier registered)', async () => {
    const att: AttachmentInput = {
      fileId: 'f1',
      filename: 'doc.pdf',
      mimeType: 'application/pdf',
      size: 1024,
      path: '/tmp/nope.pdf',
      category: 'pdf',
    };
    expect(await rectifyAttachment(att)).toBeNull();
  });

  it('returns null for missing image file', async () => {
    const att: AttachmentInput = {
      fileId: 'f1',
      filename: 'missing.png',
      mimeType: 'image/png',
      size: 0,
      path: path.join(tmpDir, 'missing.png'),
      category: 'image',
    };
    expect(await rectifyAttachment(att)).toBeNull();
  });
});
