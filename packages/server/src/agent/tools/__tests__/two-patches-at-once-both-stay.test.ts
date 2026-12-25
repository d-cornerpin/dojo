// Two agents patching different lines of one file at the same moment: both changes are in it afterwards.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, HELPER, MAIN } from './scratch-dojo.js';

const dojo = await scratchDojo('two-patches', { 'shared.txt': 'first\nsecond\n' });

describe('two patches of one file at once', () => {
  it('keeps both', async () => {
    const file = path.join(dojo.home, 'shared.txt');
    await Promise.all([
      dojo.text(MAIN, 'file_patch', { path: file, patches: [{ search: 'first', replace: 'one' }] }),
      dojo.text(HELPER, 'file_patch', { path: file, patches: [{ search: 'second', replace: 'two' }] }),
    ]);
    expect(fs.readFileSync(file, 'utf8')).toBe('one\ntwo\n');
  });
});
