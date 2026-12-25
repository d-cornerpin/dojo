// A file that is not there is answered with the closest names in its folder, to an agent that may list that folder.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN, HELPER, OPEN_SCOPE } = await import('./scratch-dojo.js');
// The helper may read any file under work/open, and under work/shut only the one path it guesses.
const scope = { ...OPEN_SCOPE, file_read: ['**/work/open/**', '**/work/shut/budget.md'] };
const { home, text } = await scratchDojo('missing-file', {
  'work/open/2024-budget-final.md': 'x', 'work/open/notes.txt': 'x', 'work/open/a.png': 'x',
  'work/open/b.png': 'x', 'work/open/c.png': 'x', 'work/open/d.png': 'x', 'work/open/old/kept.md': 'x',
  'work/shut/budget-private.md': 'x',
}, scope);
const at = (...p: string[]) => path.join(home, 'work', ...p);

describe('a missing file is answered with the closest names beside it', () => {
  it.each([
    ['file_read', { path: at('open', 'budget.md') }],
    ['file_patch', { path: at('open', 'budget.md'), patches: [{ search: 'x', replace: 'y' }] }],
  ] as const)('%s names them, the likeliest first and at most five', async (tool, args) => {
    const answer = await text(MAIN, tool, args);
    expect(answer).toContain(`Closest names in ${at('open')}: "2024-budget-final.md", `);
    expect(answer.split('Closest names in ')[1].match(/"[^"]+"/g)).toHaveLength(5);
  });

  it('file_list does the same for a missing folder, and marks a folder as one', async () => {
    expect(await text(MAIN, 'file_list', { path: at('open', 'odl') })).toContain('"old/"');
  });

  it('gives no names from a folder the agent may not list', async () => {
    const answer = await text(HELPER, 'file_read', { path: at('shut', 'budget.md') });
    expect(answer).toContain('File not found');
    expect(answer).not.toContain('budget-private');
  });
});
