import { describe, expect, it } from 'vitest';
import { toolResultText } from '../lib/tool-result-text';

// A picture a file_read kept is a reference, not the picture itself: the chip names the file, not a vague line.
const picture = { type: 'image', source: { type: 'path', path: '/dojo/pictures/sunset.png', media_type: 'image/png', width: 640, height: 480, bytes: 2048 } };

describe('a read picture chip names its file', () => {
  it('names the file, the pixel size and the size, and never the folder', () => {
    expect(toolResultText([picture])).toBe('[Picture: sunset.png, 640x480, 2 KB]');
  });

  it('leaves out the size and the pixel size when the block lacks them', () => {
    const bare = { type: 'image', source: { type: 'path', path: 'sunset.png', media_type: 'image/png' } };
    expect(toolResultText([bare])).toBe('[Picture: sunset.png]');
  });

  it('keeps the old line for a base64 image', () => {
    const inline = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aW1n' } };
    expect(toolResultText([inline])).toBe('[Image content, visible to model via vision]');
  });

  it('joins a text block and a reference block with a newline', () => {
    expect(toolResultText([{ type: 'text', text: 'Here it is.' }, picture])).toBe('Here it is.\n[Picture: sunset.png, 640x480, 2 KB]');
  });
});
