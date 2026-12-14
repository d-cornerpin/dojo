// The main agent is never blocked, only warned: a shell line that writes the Dojo's own database through a
// redirect still raises the warn-once hurdle, whether the operator stands apart or is joined to the path.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { wouldWreck } = await import('../destructive-gate.js');

describe('a redirect onto the Dojo database still warns', () => {
  it.each([
    'echo x > ~/.dojo/data/dojo.db',
    'echo x>>~/.dojo/data/dojo.db',
  ])('warns: %s', (script) => {
    expect(wouldWreck('shell', { script })).not.toBeNull();
  });
});
