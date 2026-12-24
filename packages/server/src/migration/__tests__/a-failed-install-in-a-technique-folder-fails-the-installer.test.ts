// A failed install inside a technique folder fails the installer.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ all: () => techniques }) }) }));

import { runInstaller, techniques } from './an-installer-run.js';

describe('the dependency installer', () => {
  it('ends with a failure when an install into a technique folder fails', () => {
    const run = runInstaller([{ name: 'Local', manifest: { language_packages: [
      { manager: 'npm', package: 'a', install_in: '.' },
    ] } }], 'npm');
    expect(run.output).toContain('ran npm install a');
    expect(run.output).not.toContain('All dependency steps completed.');
    expect(run.status).toBe(1);
  });
});
