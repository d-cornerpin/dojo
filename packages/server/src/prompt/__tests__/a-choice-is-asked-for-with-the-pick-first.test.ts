// The main agent is told to lead a choice with its own pick, to number the choices and to leave the door open.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../config/platform.js', async (original) => ({
  ...(await original<object>()),
  isPrimaryAgent: () => true,
}));

vi.mock('../../agent/tools/surface.js', () => ({ getFilteredTools: () => [] }));

const { renderDojoRules } = await import('../assembler.js');

describe('a choice is asked for with the pick first', () => {
  it('the standing rules ask for the pick, then numbered choices, then an open door', () => {
    const text = renderDojoRules('primary');
    expect(text).toMatch(/begin with "My pick:", then number the choices[^\n]*close with "Or something else\?"/);
    expect(text).toContain('first, second, third');
  });
});
