// A Plaud command runs one exact version of the Plaud program, never whatever was uploaded last.
import { describe, it, expect, vi } from 'vitest';

const calls = vi.hoisted(() => [] as Array<{ file: string; args: string[] }>);
vi.mock('node:child_process', () => ({
  execFile: (file: string, args: string[], _opts: unknown, cb: (err: unknown, out: unknown) => void) => {
    calls.push({ file, args });
    cb(null, { stdout: '[]', stderr: '' });
  },
  spawn: () => { throw new Error('not used in this test'); },
}));

const { runPlaudCommand } = await import('../client.js');

describe('a Plaud command', () => {
  it('runs a pinned version of the Plaud program', async () => {
    expect((await runPlaudCommand(['files'])).ok).toBe(true);
    expect(calls[0].file).toBe('npx');
    expect(calls[0].args[1]).toMatch(/^@plaud-ai\/cli@\d+\.\d+\.\d+$/);
  });
});
