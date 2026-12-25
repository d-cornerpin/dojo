// A failed command's result opens with its failure even when the call carried a stray argument, so its exit status is read right.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { exitStatusOf } = await import('../../../work/command-status.js');
const { text } = await scratchDojo('failed-first');

describe('a failed command with a stray argument', () => {
  it('reads as failed, and still carries the warning', async () => {
    const out = await text(MAIN, 'shell', { script: 'exit 3', purpose: 'a check' });
    expect(exitStatusOf(out)).toBe('exit 3');
    expect(out).toContain('arg(s) not in its schema, "purpose"');
  });
});
