// Nothing in the gates holds, questions or refuses a contact's alert to the owner, whatever the owner's switch
// "Your agent acts on its own" says. Driven through the real tool handler, with a stand-in `imsg`.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../tools/cat/comms.js';
import { toolResultOf } from '../../tool-outcome.js';
import { turnContext } from '../../turn-context.js';
import { initState } from '../state.js';
import { runRefusalGates } from '../steps/execute/refusal-gates.js';
import { AGENT, OWNER, PERSON, setApproved, testDb } from './helpers/reply-sender.js';
import { imsgCalls, imessageSend, imsgToolWorld, requestByIMessage } from './helpers/imsg-tool-send.js';

imsgToolWorld();

const ALERT = 'The contact asks to move Saturday\'s visit to Sunday. Is that all right?';

describe('with the switch off a contact\'s turn still texts the owner', () => {
  it.each([
    ['the switch row says off', () => testDb().prepare(`INSERT INTO config (key, value) VALUES ('initiative', 'off')`).run()],
    ['a fresh box with no switch row', () => {}],
  ])('%s: the send goes once and is delivered', async (_case, plantSwitch) => {
    plantSwitch();
    setApproved([OWNER, PERSON]);
    requestByIMessage();
    const live = turnContext(AGENT)!;
    live.address = { kind: 'person', name: 'the contact', relation: 'known_contact', isOwner: false, senderId: PERSON,
      routed: true, deliveryChannel: 'imessage', boundChannel: 'imessage', inboundChannel: 'imessage' } as never;

    const call = { id: 'call-im', name: 'imessage_send', arguments: { recipient: OWNER, message: ALERT } } as never;
    const state = initState({ agentId: AGENT, turnNumber: 7, lastUserMessageContent: null } as never) as never;
    expect(runRefusalGates(state, call,
      { agentId: AGENT, turnNumber: 7, turnCtx: live, result: { toolCalls: [call] } } as never).refusal).toBeNull();
    expect(live.refusedOnceSigs.size).toBe(0);

    const outcome = await imessageSend({ recipient: OWNER, message: ALERT });
    expect(outcome.kind).toBe('applied');
    const result = toolResultOf(outcome);
    expect(result.isError).not.toBe(true);
    expect(result.content).not.toContain('nothing ran');
    expect(result.content).not.toContain('repeat the exact same call');
    expect(imsgCalls()).toEqual([expect.stringContaining(OWNER)]);
    expect(testDb().prepare('SELECT channel, outcome, recipient_id FROM deliveries').all()).toEqual([{ channel: 'imessage', outcome: 'delivered', recipient_id: OWNER }]);
  });
});
