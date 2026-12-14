// A picture read with `file_read` is kept by reference, not by its bytes: the stored form names the
// path, media type, pixel size and byte size, so history does not carry base64 for every picture read.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

vi.mock('../../../db/connection.js', () => ({
  getDb: () => ({
    prepare: () => ({ run: () => ({}), get: () => ({}), all: () => [] }),
    exec: () => ({}),
    transaction: (fn: () => unknown) => () => fn(),
  }),
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => { /* no-op */ } }));

import { fsHandlers } from '../cat/fs.js';
import { runWithToolCallId } from '../../turn-state.js';
import { attachCallCapability, mintCallCapability } from '../../effects/capability.js';
import { grantsForCall } from '../../effects/scopes.js';
import { effectsFor } from '../registry.js';
import type { ToolCall } from '@dojo/shared';

const AGENT = 'agent-1';
let tmpDir: string;

beforeEach(() => { tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'pic-ref-')); });
afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

/** The 24 header bytes `imagePixelDimensions` reads: PNG signature, IHDR length and name, w, h. */
function fakePng(w: number, h: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(w, 16);
  header.writeUInt32BE(h, 20);
  return Buffer.concat([header, crypto.randomBytes(4096)]);
}

async function readPicture(file: string): Promise<Array<{ type: string; [key: string]: unknown }>> {
  const args = { path: file };
  return runWithToolCallId(AGENT, 'pic-read', async () => {
    attachCallCapability(mintCallCapability({
      agentId: AGENT, tool: 'file_read', callId: 'pic-read',
      grants: grantsForCall(AGENT, effectsFor('file_read'), args),
    }));
    const toolCall = { id: 'pic-read', name: 'file_read', input: args } as unknown as ToolCall;
    await fsHandlers['file_read']({
      agentId: AGENT, name: 'file_read', args, callId: 'pic-read', toolCall,
    });
    return (toolCall as unknown as Record<string, unknown>).__contentBlocks as Array<{ type: string; [key: string]: unknown }>;
  });
}

describe('a picture read with file_read is kept by reference', () => {
  it('the image block names the path, media type, pixel size and byte size, and holds no base64', async () => {
    const file = path.join(tmpDir, 'photo.png');
    fs.writeFileSync(file, fakePng(640, 480));
    const blocks = await readPicture(file);
    const image = blocks.find((b) => b.type === 'image');
    expect(image).toBeDefined();
    expect(image!.source).toEqual({ type: 'path', path: file, media_type: 'image/png', width: 640, height: 480, bytes: fs.statSync(file).size });
    expect(JSON.stringify(blocks)).not.toContain('data');
  });
});
