// The one owner of a session reset clears the session scratch and never fails the reset.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const cleared: string[] = [];
vi.mock('../../tools/tool-docs.js', () => ({
  clearSessionLoadedTools: (id: string) => cleared.push(`tools:${id}`),
}));

describe('THE OWNER clears the session scratch, and a failure never fails the reset', () => {
  beforeEach(() => { cleared.length = 0; });

  it('clears the session-loaded tool docs', async () => {
    const { forgetSessionScratch } = await import('../session-forget.js');
    await forgetSessionScratch('agent-1');
    expect(cleared).toEqual(['tools:agent-1']);
  });

  it('is best-effort: a throwing clear never fails the reset', async () => {
    const { forgetSessionScratch } = await import('../session-forget.js');
    const docs = await import('../../tools/tool-docs.js');
    const original = docs.clearSessionLoadedTools;
    // No door may fail a reset over its scratch state.
    (docs as { clearSessionLoadedTools: (id: string) => void }).clearSessionLoadedTools = () => {
      throw new Error('tool-docs module unavailable');
    };
    try {
      await expect(forgetSessionScratch('agent-2')).resolves.toBeUndefined();
      expect(cleared).toEqual([]);
    } finally {
      (docs as { clearSessionLoadedTools: (id: string) => void }).clearSessionLoadedTools = original;
    }
  });
});
