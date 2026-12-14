// A picture read with `file_read` rides inside the tool_result block, not at the top of the message.
// Counting images only at the top level billed its base64 as text: hundreds of thousands of tokens
// for a picture the provider charges a few hundred to 16,387 for.

import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { estimateTokens, estimateImageTokens } from '../budget.js';
import { messageTokens } from '../lanes.js';

// `imagePixelDimensions` reads only the magic bytes and the IHDR dimensions at offsets 16 and 20;
// the rest of the buffer is entropy we control, so byte size cannot move the expected cost.
function fakePng(w: number, h: number, kiloBytes: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(w, 16);
  header.writeUInt32BE(h, 20);
  return Buffer.concat([header, crypto.randomBytes(kiloBytes * 1024)]);
}

const imageBlock = (buf: Buffer): Anthropic.ContentBlockParam => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: buf.toString('base64') },
});

describe('a picture in a tool result is counted by its pixels', () => {
  it('bills a nested image like the same picture at the top level', () => {
    const inner: Anthropic.ContentBlockParam[] = [
      { type: 'text' as const, text: 'read: photo.png' },
      imageBlock(fakePng(1024, 1024, 600)),
    ];
    const nested = messageTokens({
      role: 'user',
      content: [{ type: 'tool_result' as const, tool_use_id: 'tu_1', content: inner }],
    });
    // ~800K base64 chars as text would claim ~200,000 tokens; the pixels say 1,477 plus the envelope.
    expect(nested).toBeLessThan(20_000);
    expect(nested).toBeGreaterThanOrEqual(estimateImageTokens(1024, 1024));

    const top = messageTokens({ role: 'user', content: inner });
    // The two costs differ only by the tool_result envelope text, never by the image's bytes.
    expect(Math.abs(nested - top)).toBeLessThan(100);

    const textOnly = [
      { type: 'tool_result' as const, tool_use_id: 'tu_2', content: [{ type: 'text' as const, text: 'plain output' }] },
    ] as Anthropic.ContentBlockParam[];
    expect(messageTokens({ role: 'user', content: textOnly }))
      .toBe(estimateTokens(JSON.stringify(textOnly)));
  });
});
