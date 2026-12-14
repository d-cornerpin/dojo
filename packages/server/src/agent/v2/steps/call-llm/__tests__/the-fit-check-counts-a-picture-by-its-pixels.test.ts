// The fit check sizes the assembled array for the model about to be dialed. A picture must cost its
// pixels (what a provider bills), never the length of its base64 text: a 2 MB PNG counted as text read
// as ~720K tokens and forced a needless re-assembly or refusal. Driven through the exported estimator.

import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { estimateAssembledArrayTokens } from '../reassemble-for-fit.js';
import { estimateImageTokens, estimateTokens } from '../../../../../memory/budget.js';

/** A fake PNG: magic bytes, IHDR size big-endian at offsets 16/20, then a ~2 MB payload. */
function fakePng(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return Buffer.concat([header, randomBytes(2 * 1024 * 1024)]);
}

function imageBlock(): Anthropic.ImageBlockParam {
  return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: fakePng(2000, 1500).toString('base64') } };
}

const IMAGE_TOKENS = estimateImageTokens(2000, 1500);
const SYSTEM_PROMPT = 'You keep count of the crates on the dock and report the running total.';

function estimateWith(content: Anthropic.ContentBlockParam[]): number {
  return estimateAssembledArrayTokens(SYSTEM_PROMPT, [{ role: 'user', content }]);
}

describe('the fit check counts a picture by its pixels', () => {
  it('an upload at the top of a user message costs its pixels, not its base64 text', () => {
    const estimate = estimateWith([imageBlock()]);
    expect(estimate).toBeGreaterThanOrEqual(IMAGE_TOKENS);
    expect(estimate, 'a 2 MB PNG must not bill hundreds of thousands of tokens').toBeLessThan(20_000);
  });

  it('the same picture inside a tool_result costs the same, not its base64 text', () => {
    const estimate = estimateWith([{ type: 'tool_result', tool_use_id: 'tu-1', content: [imageBlock()] }]);
    expect(estimate, 'a picture read by file_read must not bill hundreds of thousands of tokens').toBeLessThan(20_000);
  });

  it('a conversation of text only costs exactly what the text count cost', () => {
    const messages = [
      { role: 'user' as const, content: 'How many crates are on the north dock now?' },
      { role: 'assistant' as const, content: 'Four hundred and twelve, of which nine are damaged.' },
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'And on the south dock?' }] },
    ];
    const expected = estimateTokens(SYSTEM_PROMPT) + messages.reduce(
      (sum, m) => sum + estimateTokens(typeof m.content === 'string' ? m.content : JSON.stringify(m.content)), 0);
    expect(estimateAssembledArrayTokens(SYSTEM_PROMPT, messages)).toBe(expected);
  });
});
