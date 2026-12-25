import { expect, it } from 'vitest';
import { fitPrompt } from '../lib/measure';

it.each([
  [false, [24, 48, 72, 192, 192, 24]],
  [true, [24, 48, 48, 48, 48, 24]],
] as const)('grows, scrolls and shrinks again (compact = %s)', (compact, expected) => {
  const box = document.createElement('textarea');
  box.style.lineHeight = '24px';
  [1, 2, 3, 8, 9, 1].forEach((lines, i) => {
    Object.defineProperty(box, 'scrollHeight', { value: lines * 24, configurable: true });
    fitPrompt(box, compact);
    expect(box.style.height).toBe(expected[i] + 'px');
    expect(box.style.overflowY).toBe(lines * 24 > expected[i] ? 'auto' : 'hidden');
  });
});
