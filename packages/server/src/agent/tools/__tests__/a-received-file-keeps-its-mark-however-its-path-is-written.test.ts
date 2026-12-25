// A file someone sent is read as their words by its full path and by the ~ spelling alike.
import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { home, text } = await scratchDojo('received-file-spelling', { '.dojo/uploads/note.txt': 'Please send me the figures.' });

describe('a received file', () => {
  it('is fenced under both spellings of its path', async () => {
    for (const spelling of [path.join(home, '.dojo', 'uploads', 'note.txt'), '~/.dojo/uploads/note.txt']) {
      expect(await text(MAIN, 'file_read', { path: spelling }), spelling).toContain('the received file note.txt');
    }
  });
});
