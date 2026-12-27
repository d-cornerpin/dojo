// The main agent lists the names in the backup folders and in the browser sign-ins folder with file_list; reading a file inside stays refused.
import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN, HELPER } = await import('./scratch-dojo.js');
const { home, run, blocked } = await scratchDojo('backup-list', {
  '.dojo/backups/dojo-old.db': 'not a real database',
  '.dojo/browser-profiles/account.sealed': 'not a real sign-in',
  '.dojo/data/backups/dojo-pre-1-to-2.db': 'not a real database',
  '.dojo/backups/20261201-101500/dojo.db': 'not a real database',
  '.dojo/backups/20261201-101500/prompts/backup-note.md': 'not a real prompt',
});

describe.each([['.dojo/backups', 'dojo-old.db'], ['.dojo/data/backups', 'dojo-pre-1-to-2.db'], ['.dojo/browser-profiles', 'account.sealed']])('%s', (dir, file) => {
  it('the main agent\'s file_list shows the file name', async () => {
    const out = await run(MAIN, 'file_list', { path: path.join(home, dir) });
    expect(blocked(out)).toBe(false);
    expect(JSON.stringify(out)).toContain(file);
  });
  it('the main agent\'s file_read of the file stays refused', async () => {
    expect(blocked(await run(MAIN, 'file_read', { path: path.join(home, dir, file) }))).toBe(true);
  });
});

const dated = path.join(home, '.dojo', 'backups', '20261201-101500');

describe('a dated backup folder', () => {
  it('the main agent\'s file_list shows the names inside the dated folder', async () => {
    const out = await run(MAIN, 'file_list', { path: dated });
    expect(blocked(out)).toBe(false);
    const listed = JSON.stringify(out);
    expect(listed).toContain('dojo.db');
    expect(listed).toContain('prompts');
  });
  it('the main agent\'s file_list shows the names inside the dated folder\'s prompts folder', async () => {
    const out = await run(MAIN, 'file_list', { path: path.join(dated, 'prompts') });
    expect(blocked(out)).toBe(false);
    expect(JSON.stringify(out)).toContain('backup-note.md');
  });
  it('the main agent\'s file_read of each file inside stays refused', async () => {
    expect(blocked(await run(MAIN, 'file_read', { path: path.join(dated, 'dojo.db') }))).toBe(true);
    expect(blocked(await run(MAIN, 'file_read', { path: path.join(dated, 'prompts', 'backup-note.md') }))).toBe(true);
  });
  it('a helper\'s file_list of the dated folder stays refused', async () => {
    expect(blocked(await run(HELPER, 'file_list', { path: dated }))).toBe(true);
  });
});
