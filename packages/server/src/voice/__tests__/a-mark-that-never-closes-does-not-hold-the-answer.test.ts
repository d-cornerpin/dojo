// A stray star, bracket or backtick holds speech no longer than a long sentence does; a code fence still waits for
// its end.
import { describe, it, expect } from 'vitest';
import { StreamingSpeechBuffer } from '../text-sanitize.js';

const after = 'and then another thing on the list '.repeat(20);

describe('a mark that never closes', () => {
  it.each(['*.txt', 'a `quote', 'see [1', '**note'])('%s: the answer is spoken in parts while it is written', (mark) => {
    const buffer = new StreamingSpeechBuffer();
    const parts = buffer.pushSentencesRaw(`Look for ${mark} first, ${after}`);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(260);
  });

  it('an open code fence is held whole', () => {
    expect(new StreamingSpeechBuffer().pushSentencesRaw(`\`\`\`\n${after}`)).toEqual([]);
  });
});
