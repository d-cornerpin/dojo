// While a phone call lives, the one answer to "is anything running now" names it, so an update waits for its end.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('call-busy');
const { busyWith } = await import('../../agent/agent-status.js');
const { CallSession, registerCallSession, endCallSession } = await import('../call-session.js');

describe('a phone call', () => {
  it('is named as running from its start to its end', () => {
    registerCallSession(new CallSession({
      callSid: 'CA57', streamSid: 'MZ57', direction: 'inbound',
      fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
    }));

    expect(busyWith()).toEqual(['a phone call']);
    endCallSession('CA57', 'completed');
    expect(busyWith()).toEqual([]);
  });
});
