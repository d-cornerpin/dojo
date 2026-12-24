// An answer the small model could not finish is handed on as incomplete, not as the whole.

import { describe, it, expect, vi } from 'vitest';

const callModel = vi.fn();
vi.mock('../model.js', () => ({ callModel: (...a: unknown[]) => callModel(...a) }));
vi.mock('../../router/selector.js', () => ({ selectModel: () => ({ modelId: 'small' }) }));
vi.mock('../../inspect/redact.js', () => ({ redactText: (t: string) => t }));

import { askText } from '../ask-text.js';

const note = async (stopReason: string): Promise<string> => {
  callModel.mockResolvedValue({ content: 'the first part', stopReason });
  const out = await askText('agent-a', 'what is it?', 'a page', 'Page');
  return 'readNote' in out ? out.readNote : 'skipped';
};

describe('askText', () => {
  it.each(['length', 'max_tokens'])('an answer stopped by %s says it was cut off', async (reason) => {
    expect(await note(reason)).toContain('the answer was cut off');
  });

  it('a finished answer carries no such note', async () => {
    expect(await note('end_turn')).toBe('');
  });
});
