// The files the file tools publish rest on the declared fs_write gate.

import { describe, it, expect } from 'vitest';

import { gatesForCall } from '../gates.js';

describe('the file tools that publish what they wrote', () => {
  it('are covered by a declared fs_write gate', () => {
    // Positive evidence, not an absence: ask the gate table itself.
    for (const tool of ['file_write', 'file_append', 'file_patch']) {
      const gates = gatesForCall(tool, { path: '/tmp/x.txt' });
      expect(
        gates.some((g) => g.kind === 'fs' && g.effect === 'fs_write'),
        `${tool} must carry the declared fs_write gate`,
      ).toBe(true);
    }
  });
});
