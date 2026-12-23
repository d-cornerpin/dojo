import { describe, it, expect } from 'vitest';
import { offeredChoices } from '@dojo/shared';

describe('a numbered list after a question is read as choices', () => {
  it('reads the options of a numbered list that answers a question', () => {
    expect(offeredChoices('Which one?\n1. A (recommended)\n2. B\nAny other answer is fine.')).toEqual([
      'A',
      'B',
    ]);
  });

  it('reads bold options and strips a recommendation note', () => {
    expect(offeredChoices('Which one?\n1. **A** (my recommendation)\n2. B\nAny other answer is fine.')).toEqual([
      'A',
      'B',
    ]);
  });

  it('reads a list whose closing line offers something else, with one line after it or none', () => {
    const offer = 'My pick: A, it is quicker.\n\n1. A\n2. B\n\nOr something else?';
    expect(offeredChoices(offer)).toEqual(['A', 'B']);
    expect(offeredChoices(`${offer}\nAssumed: this week.`)).toEqual(['A', 'B']);
    expect(offeredChoices(`Which one?\n${offer}\nAssumed: this week.`)).toEqual(['A', 'B']);
    expect(offeredChoices(`${offer}\nAssumed: this week.\nMore later.`)).toBeNull();
  });

  it('ignores a numbered how-to with no question before it', () => {
    expect(offeredChoices('To set up:\n1. Do this\n2. Do that\n3. Done')).toBeNull();
    expect(offeredChoices('To set up:\n1. Do this\n2. Do that\nDid that work for you?')).toBeNull();
  });

  it('ignores a list that is not 2 to 5 options numbered from 1', () => {
    expect(offeredChoices('Which one?\n1. A\n2. B\n3. C\n4. D\n5. E\n6. F')).toBeNull();
    expect(offeredChoices('Which one?\n1. A')).toBeNull();
    expect(offeredChoices('Which one?\n1. A\n3. B')).toBeNull();
  });

  it('ignores an option longer than 80 characters', () => {
    expect(offeredChoices(`Which one?\n1. ${'x'.repeat(81)}\n2. B`)).toBeNull();
  });

  it('ignores a list with two trailing lines after it', () => {
    expect(offeredChoices('Which one?\n1. A\n2. B\nAny other is fine.\nOr say none.')).toBeNull();
  });

  it('reads the last of two lists only when that one qualifies', () => {
    expect(offeredChoices('Which?\n1. A\n2. B\n\nWhich other?\n1. C\n2. D')).toEqual(['C', 'D']);
    expect(offeredChoices('Which?\n1. A\n2. B\n\nWhich?\n1. C\n2. D\n3. E\n4. F\n5. G\n6. H')).toBeNull();
  });
});
