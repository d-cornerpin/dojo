// The people a send refusal names are the people the agent may reach: an owner-only grant names the owner alone, and
// no grant names nobody.
import { describe, it, expect, vi } from 'vitest';

const senders = vi.hoisted(() => [{ name: 'Owner Example', address: '+12025550199', is_primary: true }, { name: 'Patron Example', address: '+12025550100' }]);
vi.mock('../../access/read.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  mayUseChannel: (id: string) => id !== 'no-grant',
  mayReachOthersOn: (id: string) => id === 'primary',
}));
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getSafeSenders: () => senders }));

import { refuseSendWithNoRecipient } from '../send-recipient.js';

const refusal = (agentId: string): string => refuseSendWithNoRecipient(agentId, 'imessage_send', { message: 'hi' }, 'c')!.content;

describe('an owner-only helper is told of the owner alone', () => {
  it('names each caller only the people it may reach', () => {
    expect(refusal('primary')).toContain('Patron Example');
    expect(refusal('owner-only')).toContain('Owner Example');
    expect(refusal('owner-only')).not.toContain('Patron Example');
    expect(refusal('no-grant')).not.toContain('People you can reach');
  });
});
