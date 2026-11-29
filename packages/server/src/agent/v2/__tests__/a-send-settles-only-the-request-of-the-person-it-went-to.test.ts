// During a contact's turn, the agent's text to the owner leaves the contact's request open; its text to the contact
// closes it. Driven through executeTool, with a stand-in `imsg`.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../tools/cat/comms.js';
import { turnContext } from '../../turn-context.js';
import { OWNER, PERSON, setApproved } from './helpers/reply-sender.js';
import { imsgToolWorld, requestByIMessage, imessageSend, askState } from './helpers/imsg-tool-send.js';

imsgToolWorld();

describe('a send settles only the request of the person it went to', () => {
  it('a text to the owner during the contact\'s turn leaves the contact\'s request open; the text to the contact closes it', async () => {
    setApproved([OWNER, PERSON]);
    const id = requestByIMessage();
    turnContext('agent-main')!.address = {
      kind: 'person', name: 'the contact', relation: 'known_contact', isOwner: false, senderId: PERSON, routed: true,
      deliveryChannel: 'imessage', boundChannel: 'imessage', inboundChannel: 'imessage',
    } as never;
    await imessageSend({ recipient: OWNER, message: 'The contact asks about Saturday. What should I tell them?' });
    expect(askState(id).state).toBe('claimed');
    await imessageSend({ message: 'I am checking on that one, back to you soon.' });
    expect(askState(id).state).toBe('done');
  });
});
