import { it, expect } from 'vitest';
import { browserArgs, normalizeBrowserArgs } from '../browser/contract.js';
it('passes an empty text through normalization but rejects a missing value', () => {
  const args = { action: 'type', selector: '#q' };
  expect(browserArgs.parse(normalizeBrowserArgs({ ...args, text: '', ref: '' }))).toEqual({ ...args, text: '' });
  expect(browserArgs.safeParse(normalizeBrowserArgs(args)).success).toBe(false);
});
