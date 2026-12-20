import { describe, it, expect } from 'vitest';
import { stripAttachmentTags } from '@dojo/shared';

describe('the model-only file notes are removed in one shared place', () => {
  it('drops the attached-file note and its path line', () => {
    const stored = 'look at this\n\n[Image attached: cat.png (10 bytes), fileId: f-1]\nPath: /tmp/example/1_cat.png';
    expect(stripAttachmentTags(stored)).toBe('look at this');
  });

  it('leaves a message with no note unchanged', () => {
    expect(stripAttachmentTags('just words')).toBe('just words');
  });
});
