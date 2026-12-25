// A yes/no in any words a model uses, at any depth and under a near-miss name, reaches the tool as the yes/no it meant;
// one that is neither stops the call before anything is done.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { home, text } = await scratchDojo('yes-or-no');
const file = path.join(home, 'words.txt');
const patch = (each: object, options: object = {}) =>
  text(MAIN, 'file_patch', { path: file, patches: [{ search: 'old', replace: 'new', ...each }], ...options });

beforeEach(() => fs.writeFileSync(file, 'old old\n'));

describe('a yes or a no', () => {
  it.each([{ dryRun: true }, { dry_run: 1 }, { dryRun: 'yes' }])('%o previews and writes nothing', async (options) => {
    expect(await patch({}, options)).toContain('[Dry run');
    expect(fs.readFileSync(file, 'utf8')).toBe('old old\n');
  });

  it.each(['false', 'no', 0])('replace_all %o inside a patch changes only the first match', async (no) => {
    await patch({ replace_all: no });
    expect(fs.readFileSync(file, 'utf8')).toBe('new old\n');
  });

  it('one that is neither refuses the call with its name', async () => {
    expect(await patch({ replace_all: 'maybe' })).toBe('Error: `patches[0].replace_all` must be true or false. Nothing was done.');
    expect(fs.readFileSync(file, 'utf8')).toBe('old old\n');
    expect(await text(MAIN, 'delete_group', { group_id: 'g', terminate_members: 'keep them' })).toContain('`terminate_members` must be true or false');
  });
});
