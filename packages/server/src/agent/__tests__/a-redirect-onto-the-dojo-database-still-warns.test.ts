// The destructive-command check names a shell line that writes the Dojo's own database through a redirect,
// whether the operator stands apart or is joined to the path, so the warn-once hurdle is raised for it.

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
