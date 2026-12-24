// A technique's name is text in the installer, never shell.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ all: () => techniques }) }) }));

import { runInstaller, techniques } from './an-installer-run.js';

describe('the dependency installer', () => {
  it('runs every technique after one whose name holds a dollar sign', () => {
    const run = runInstaller([
      { name: 'Earn $5 a day $(echo run)', manifest: { manual_steps: ['sign up'] } },
      { name: 'Next', manifest: { language_packages: [{ manager: 'npm', package: 'a' }] } },
    ]);
    expect(run.output).toContain('=== Earn 5 a day (echo run) ===');
    expect(run.output).toContain('ran npm install -g a');
    expect(run.status).toBe(0);
  });
});
