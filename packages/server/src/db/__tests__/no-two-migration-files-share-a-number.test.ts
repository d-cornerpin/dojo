// One number names one step: the runner orders files by name and records each by its name, so a
// number shared by two files would let both claim the same step.

import { describe, it, expect } from 'vitest';
import { migrationFileNames } from '../migrations.js';

describe('no two migration files share a number', () => {
  it('each step number appears in at most one file name', () => {
    const counts = new Map<string, number>();
    for (const name of migrationFileNames()) {
      const step = /^(\d+[a-z]?)/.exec(name)?.[1] ?? name;
      counts.set(step, (counts.get(step) ?? 0) + 1);
    }
    const repeated = [...counts].filter(([, n]) => n > 1);
    expect(repeated).toEqual([]);
  });
});
