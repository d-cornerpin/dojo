// On a phone call the agent never reads code, a web address, a file path or a long list aloud, and offers it by text
// or on the dashboard only to the owner, on inbound and outbound calls alike. A turn that is not a call has no such line.
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../db/connection.js', () => ({ getDb: () => { throw new Error('no database in this test'); }, closeDb: () => undefined, getDbPath: () => ':memory:' }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()),
  getOwnerName: () => 'the owner',
  getPrimaryAgentName: () => 'Agent',
}));
import { renderPhoneConduct } from '../assembler.js';

const NEVER_ALOUD = 'Never read code, a web address, a file path or a long list aloud';
const OFFER_TO_OWNER = /[^.]*the owner[^.]*text it[^.]*dashboard[^.]*\./;

describe('a caller is offered code by text, not read it', () => {
  for (const direction of ['inbound', 'outbound']) {
    it(`an ${direction} call never reads it aloud and offers it by text or on the dashboard only to the owner`, () => {
      const text = renderPhoneConduct('phone', `Hello\nDirection: ${direction}\nCallback: +12025550100`, undefined) ?? '';
      expect(text).toContain(NEVER_ALOUD);
      expect(text).toMatch(OFFER_TO_OWNER);
    });
  }

  it('a turn that is not a call has no such line', () => {
    expect(renderPhoneConduct('dashboard', 'Hello', undefined) ?? '').not.toContain(NEVER_ALOUD);
  });
});
