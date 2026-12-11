// A file shown to the user is attached to the reply and linked, so it is asked the same question as a share: a
// picture-named copy directly in the data folder is refused for every agent, an ordinary picture is not.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('show-leaves', {
  '.dojo/data/copy.png': 'a copy under a picture name', 'pictures/a.png': 'PICTURE',
});

describe('a file shown to the user is checked as leaving the Mac', () => {
  it.each([['the main agent', MAIN], ['a helper', HELPER]])('%s is refused a data-folder copy', async (_who, agent) => {
    expect(await text(agent, 'show_to_user', { file_paths: [path.join(home, '.dojo', 'data', 'copy.png')] })).toMatch(/BLOCKED|refused/);
  });
  it('an ordinary picture is not refused', async () => {
    expect(await text(MAIN, 'show_to_user', { file_paths: [path.join(home, 'pictures', 'a.png')] })).not.toMatch(/BLOCKED|refused/);
  });
});
