// The turn header names a channel in the same words every other reply line uses.
import { describe, it, expect } from 'vitest';
import { renderCounterpartyHeader, type TurnCounterparty } from '../counterparty.js';
import { deliveryLabel } from '../turn-address.js';

const cp = (over: Partial<TurnCounterparty>): TurnCounterparty => ({
  kind: 'user', name: 'A Contact', relation: 'owner', channel: 'dashboard',
  senderId: null, threadId: null, senderIsAgent: false, ...over,
});

describe('the turn header names a channel like every reply line does', () => {
  it('a voice counterparty is named with deliveryLabel voice, not the header own wording', () => {
    const header = renderCounterpartyHeader(cp({ channel: 'voice' }));
    expect(header).toContain(deliveryLabel('voice'));
    expect(header).not.toMatch(/voice \(speaking out loud\)/);
  });

  it('an a2a counterparty still says agent-to-agent (A2A)', () => {
    const header = renderCounterpartyHeader(cp({ kind: 'agent', channel: 'a2a', threadId: 'abcd1234' }));
    expect(header).toContain('agent-to-agent (A2A)');
  });

  it('an iMessage counterparty says iMessage', () => {
    const header = renderCounterpartyHeader(cp({ channel: 'imessage' }));
    expect(header).toContain('iMessage');
  });
});
