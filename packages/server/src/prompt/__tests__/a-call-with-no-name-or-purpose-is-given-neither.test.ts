// A call's lines that hold no name or no purpose give the agent none: the next line is never read as one.
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../db/connection.js', () => ({ getDb: () => { throw new Error('no database in this test'); }, closeDb: () => undefined, getDbPath: () => ':memory:' }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()),
  getOwnerName: () => 'the owner',
  getPrimaryAgentName: () => 'Agent',
}));
import { renderPhoneConduct } from '../assembler.js';

const call = (direction: string) =>
  `Hello\n\nCall SID: CA1\nTo: +12025550100\nDirection: ${direction}\nTheir Name: \nPurpose: \nCallback: +12025550100`;

describe('a call with no name or purpose is given neither', () => {
  it('outbound: the opening asks for no particular name and states no purpose', () => {
    const out = renderPhoneConduct('phone', call('outbound'), undefined)!;
    expect(out).toContain('"Hi, is this [their name]? This is Agent."');
    expect(out).not.toContain('calling about');
    expect(out).not.toContain('Callback:');
  });

  it('inbound: the caller is not named after a line of the call', () => {
    const out = renderPhoneConduct('phone', call('inbound'), undefined)!;
    expect(out).toContain('now let the caller state their business');
    expect(out).not.toContain('Purpose:');
  });
});
