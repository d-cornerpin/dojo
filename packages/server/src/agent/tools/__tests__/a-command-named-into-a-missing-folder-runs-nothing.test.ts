// A command whose folder does not exist is not run at all, never in the Dojo's own folder instead.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { toolResultOf } = await import('../../tool-outcome.js');
const { home, run } = await scratchDojo('missing-cwd', { 'project/a.txt': 'a' });

describe('a command named into a folder that does not exist', () => {
  it.each([
    ['shell', (f: string) => ({ script: `touch ${f}` })],
    ['exec', (f: string) => ({ argv: ['touch', f] })],
  ] as const)('%s runs nothing and says so; in a real folder it runs', async (tool, args) => {
    const mark = path.join(home, `${tool}-ran`);
    const missed = toolResultOf(await run(MAIN, tool, { ...args(mark), cwd: path.join(home, 'projct') }));
    expect(missed.isError).toBe(true);
    expect(missed.content).toContain('is not an existing folder; nothing was run');
    expect(fs.existsSync(mark)).toBe(false);
    expect(toolResultOf(await run(MAIN, tool, { ...args(mark), cwd: path.join(home, 'project') })).isError).toBe(false);
    expect(fs.existsSync(mark)).toBe(true);
  });
});
