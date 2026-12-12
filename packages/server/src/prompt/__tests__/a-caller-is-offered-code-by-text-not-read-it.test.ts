// On a phone call the agent is told to say what a piece of code, a web address, a file path or a long list is and to
// offer it by text or on the dashboard, never to read it aloud. A turn that is not a call gets no such line.
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../db/connection.js', () => ({ getDb: () => { throw new Error('no database in this test'); }, closeDb: () => undefined, getDbPath: () => ':memory:' }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()),
  getOwnerName: () => 'the owner',
  getPrimaryAgentName: () => 'Agent',
}));
import { renderPhoneConduct } from '../assembler.js';

const SENTENCE = 'Never read code, a web address, a file path or a long list aloud: say in a few words what it is and offer to text it or put it on the dashboard.';

describe('a caller is offered code by text, not read it', () => {
  it('an inbound call is told to offer it by text or on the dashboard', () => {
    expect(renderPhoneConduct('phone', 'Hello\nDirection: inbound\nCallback: +12025550100', undefined)).toContain(SENTENCE);
  });

  it('an outbound call is told the same', () => {
    expect(renderPhoneConduct('phone', 'Hello\nDirection: outbound\nCallback: +12025550100', undefined)).toContain(SENTENCE);
  });

  it('a turn that is not a call has no such line', () => {
    expect(renderPhoneConduct('dashboard', 'Hello', undefined) ?? '').not.toContain(SENTENCE);
  });
});