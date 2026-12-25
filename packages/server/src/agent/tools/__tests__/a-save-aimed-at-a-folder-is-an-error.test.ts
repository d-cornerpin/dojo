// A save that names a folder saves nothing, so its answer is an error, with the path to use instead.
import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { toolResultOf } = await import('../../tool-outcome.js');
const { home, run } = await scratchDojo('folder-target', { 'notes/a.md': 'a' });

describe('a save aimed at a folder', () => {
  it.each(['file_write', 'file_append'])('%s answers an error that names a file to use', async (tool) => {
    const r = toolResultOf(await run(MAIN, tool, { path: path.join(home, 'notes'), content: 'x' }));
    expect(r.isError).toBe(true);
    expect(r.content).toContain(path.join(home, 'notes', 'brief.md'));
  });
});
