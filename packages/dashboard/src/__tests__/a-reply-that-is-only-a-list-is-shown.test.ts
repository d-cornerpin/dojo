// A stored message is read as content blocks only when it is one; any other JSON is the words themselves.
import { describe, it, expect } from 'vitest';
import { parseMessageContent } from '../lib/message-content';

describe('a reply that is only a list', () => {
  it.each(['[1,2,3]', '[null]', '["a","b"]', '[]', '[{"type":"ticket"}]'])('%s is shown as it stands', (raw) => {
    expect(parseMessageContent(raw)).toEqual({ text: raw });
  });

  it('a real block array is still read as blocks', () => {
    const raw = JSON.stringify([{ type: 'text', text: 'hello' }, { type: 'tool_use', id: 't', name: 'file_read' }]);
    expect(parseMessageContent(raw).text).toBe('hello');
    expect(parseMessageContent(raw).blocks).toHaveLength(2);
  });
});
