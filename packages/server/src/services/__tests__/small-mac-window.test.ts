import os from 'node:os';
import { it, vi, expect } from 'vitest';
import { desiredDecisionWindowTokens } from '../decision-window.js';
vi.mock('../dojo-working-memory.js', () => ({ writerJobWindowTokens: async () => 65536 }));
it('only limits the derived tag on the smaller machine', async () => {
  const ram = vi.spyOn(os, 'totalmem');
  try {
    ram.mockReturnValue(16 * 2 ** 30);
    expect(await desiredDecisionWindowTokens()).toBe(16384);
    ram.mockReturnValue(24 * 2 ** 30);
    expect(await desiredDecisionWindowTokens()).toBeGreaterThan(16384);
  } finally { ram.mockRestore(); }
});
