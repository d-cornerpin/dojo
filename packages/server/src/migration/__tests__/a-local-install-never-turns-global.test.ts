// A package asked for inside a folder is installed there or not at all, and the run says which.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ all: () => techniques }) }) }));

import { runInstaller, techniques } from './an-installer-run.js';

describe('the dependency installer', () => {
  it('names a folder it cannot use, installs nothing globally and reports failure', () => {
    const run = runInstaller([{ name: 'Local', manifest: { language_packages: [{ manager: 'npm', package: 'a', install_in: 'My Tools' }] } }]);
    expect(run.output).not.toContain('ran npm');
    expect(run.output).toContain('My Tools');
    expect(run.status).toBe(1);
  });
});
