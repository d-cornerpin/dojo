// The main agent lists the names in both backup folders with file_list; reading a file inside either stays refused.
import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { home, run, blocked } = await scratchDojo('backup-list', {
  '.dojo/backups/dojo-old.db': 'not a real database',
  '.dojo/data/backups/dojo-pre-1-to-2.db': 'not a real database',
});

describe.each([['.dojo/backups', 'dojo-old.db'], ['.dojo/data/backups', 'dojo-pre-1-to-2.db']])('%s', (dir, file) => {
  it('the main agent\'s file_list shows the file name', async () => {
    const out = await run(MAIN, 'file_list', { path: path.join(home, dir) });
    expect(blocked(out)).toBe(false);
    expect(JSON.stringify(out)).toContain(file);
  });
  it('the main agent\'s file_read of the file stays refused', async () => {
    expect(blocked(await run(MAIN, 'file_read', { path: path.join(home, dir, file) }))).toBe(true);
  });
});
