// The words the agent sent with its own tool are words this person already had this turn: a reply that repeats them
// whole is held once by the closeout floor. A text to the owner during a dashboard chat is filed under the dashboard
// conversation on the iMessage channel, so the chat never showed those words and the reply stands.
// Real imessage_send (a stand-in `imsg`), then the reply checks.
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
import { turnContext, openTurnContext, endTurnContext } from '../../turn-context.js';
import { endTurn, steered } from '../steps/post-call-classify/__tests__/post-call-kit.js';
import { testDb, AGENT, OWNER, PERSON, setApproved } from './helpers/reply-sender.js';
import { imsgToolWorld, requestByIMessage, imessageSend } from './helpers/imsg-tool-send.js';
import { claimedAsk } from './helpers/owner-stop.js';
import { pickedUp } from './helpers/live-turn.js';

const MESSAGE = 'The tickets are booked for Friday.';
const counterparty = { kind: 'user', name: 'a person', relation: 'known_contact', channel: 'imessage', senderId: PERSON, threadId: null, senderIsAgent: false };
const address = { kind: 'person', isOwner: false, boundChannel: 'imessage', autoRoutes: true, deliveryChannel: 'imessage', routed: true, inboundChannel: 'imessage', senderId: PERSON };

imsgToolWorld();

/** The owner's dashboard ask picked up by turn 7, whose conversation reads `dashboard`; opens its live turn. */
function requestByDashboard(): void {
  setApproved([OWNER, PERSON]); // the owner's own box: his number heads the approved list
  testDb().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, 'dashboard', ?)")
    .run('conv-dash', AGENT, 'the owner');
  claimedAsk('m-dash', 'conv-dash', 7);
  pickedUp(AGENT, 7);
  endTurnContext(AGENT);
  const turn = openTurnContext(AGENT);
  turn.turnNumber = 7;
  turn.root = { kind: 'ask', id: 'm-dash', sourceMessageId: 'm-dash', conversationId: 'conv-dash' };
}

describe('words sent with a tool count as already sent', () => {
  it('the person was texted these words on their own channel: the repeat is held once', async () => {
    requestByIMessage();
    const result = toolResultOf(await imessageSend({ message: MESSAGE }));
    const checked = await endTurn(MESSAGE, [{ ...result }], undefined,
      { address, root: turnContext(AGENT)!.root, replyFiles: [] },
      { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty });
    expect(steered(checked)).toEqual(['redundant-closeout']);
  });

  it('a dashboard turn whose text to the owner holds the same words: no steer, the reply stands', async () => {
    requestByDashboard();
    const result = toolResultOf(await imessageSend({ recipient: OWNER, message: MESSAGE }));
    expect(result.isError).toBeFalsy();
    const checked = await endTurn(MESSAGE, [{ ...result }], undefined,
      { conversationId: 'conv-dash', root: turnContext(AGENT)!.root, replyFiles: [] },
      { agentId: AGENT, turnNumber: 7, db: testDb() });
    expect(steered(checked)).toEqual([]);
    expect(checked.directive).toBe('exit');
    const standing = testDb().prepare(
      "SELECT content FROM messages WHERE agent_id = ? AND role = 'assistant' ORDER BY rowid DESC LIMIT 1",
    ).get(AGENT) as { content: string };
    expect(standing.content).toBe(MESSAGE);
  });
});
