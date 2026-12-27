import { it, expect } from 'vitest';
import { browserArgs, normalizeBrowserArgs } from '../browser/contract.js';
it('passes an empty text through normalization but rejects a missing value', () => {
  const args = { action: 'type', selector: '#q' };
  expect(browserArgs.parse(normalizeBrowserArgs({ ...args, text: '', ref: '' }))).toEqual({ ...args, text: '' });
  expect(browserArgs.safeParse(normalizeBrowserArgs(args)).success).toBe(false);
});
it('takes a harmless slip in the arguments for what was meant', () => {
  const click = { action: 'click', ref: 'r425' };
  for (const slip of [{ ref: 425 }, { ref: '425' }, { ref: '[r425]' }, { selector: '#pay' }, { scroll_amount: 500 }, { checked: false }])
    expect(browserArgs.parse(normalizeBrowserArgs({ ...click, ...slip }))).toEqual(click);
  expect(browserArgs.parse(normalizeBrowserArgs({ action: 'navigate', url: '192.168.1.20:8080/a' }))).toMatchObject({ url: 'http://192.168.1.20:8080/a' });
});
