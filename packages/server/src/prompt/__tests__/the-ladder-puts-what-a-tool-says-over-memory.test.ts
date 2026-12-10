// The precedence text says, after the ladder, that a tool's own description outranks a remembered refusal.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig<typeof import('../../config/platform.js')>()), getOwnerName: () => 'the owner' }));

import { renderPrecedenceLadder } from '../assembler.js';

describe('the precedence ladder', () => {
  it('ranks what a tool says it can do now over what the agent remembers', () => {
    const ladder = renderPrecedenceLadder();
    const sentence = 'What a tool\'s own description and manual say it can do NOW outranks anything you remember about what you or a tool could not do';
    expect(ladder).toContain(sentence);
    expect(ladder.indexOf(sentence)).toBeGreaterThan(ladder.indexOf('7. **Engine hints**'));
    expect(ladder).toContain('go by what it returns now. This is about what a tool is able to do; what your user told you to do or not do still ranks as the ladder above says.');
  });
});
