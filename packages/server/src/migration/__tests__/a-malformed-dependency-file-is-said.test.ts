// A dependencies.json of the wrong shape still leaves an installer that runs, and it says so.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ all: () => techniques }) }) }));

import { runInstaller, techniques } from './an-installer-run.js';

describe('the dependency installer', () => {
  it('runs and reports failure when a technique declares something that is not text', () => {
    const run = runInstaller([{ name: 'Odd', manifest: { manual_steps: [5 as never] } }]);
    expect(run.output).toContain('SKIPPED');
    expect(run.status).toBe(1);
  });

  it('still installs for the other techniques, and names the one it could not read', () => {
    const run = runInstaller([
      { name: 'Good', manifest: { language_packages: [{ manager: 'npm', package: 'left-pad' }] } },
      { name: 'Odd', manifest: { manual_steps: [5 as never] } },
    ]);
    expect(run.output).toContain('ran npm install -g left-pad');
    expect(run.output).toContain('the installs of the technique Odd');
    expect(run.status).toBe(1);
  });
});
