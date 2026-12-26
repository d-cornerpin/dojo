// A turn that dies with its process after its answer went out records no answer. The request it closed names the message,
// so the answer is new for the owner; what else that turn said is not. A turn that failed while the Dojo ran on leaves its
// request owed, and the next turn's answer is the one he finds.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { MAIN, freshDojo, summary, texts, world } = await import('./helpers/activity-dojo.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { resolveOrCreateConversation } = await import('../../memory/conversations.js');
const { insertInboundMessageIfAbsent } = await import('../../work/ask-title.js');
const { askIdForMessage, claimAsk, stampClaimingTurn } = await import('../../work/store.js');
const { reconcileOrphanedClaims } = await import('../../work/orphaned-claims.js');
const { settleAsk, settleAsksForDelivery } = await import('../../work/ask-settlement.js');
const { resetWorkingAgentsToIdleAtBoot } = await import('../../agent/agent-status.js');
const { markTurnDied, startTurn } = await import('../../agent/v2/turn-record.js');
beforeEach(freshDojo);

const ASK = askIdForMessage('asked');
/** The owner's request is taken up; the turn says `words`, each delivered to the dashboard when `delivered`. */
function answering(words: string[], delivered = true): number {
  const conversationId = resolveOrCreateConversation(MAIN, { channel: 'dashboard', provider: null, counterpartyId: 'owner', threadRoot: null });
  insertInboundMessageIfAbsent({ id: 'asked', agentId: MAIN, role: 'user', content: 'Which train?', channel: 'dashboard', senderId: 'owner',
    authorized: true, conversationId, inboundMeta: JSON.stringify({ channel: 'dashboard', authorized: true, relation: 'owner' }) } as never);
  claimAsk(ASK, MAIN);
  const turnNumber = startTurn({ agentId: MAIN, kind: 'user', subjectKind: 'conv', subjectId: null, rootKind: 'ask', rootId: 'asked', sourceMessageId: 'asked', convKey: null,
    pickupSeq: world.db!.prepare('SELECT MAX(seq) FROM messages').pluck().get() as number });
  stampClaimingTurn(ASK, turnNumber);
  words.forEach((content, i) => {
    const { id } = insertMessage({ agentId: MAIN, role: 'assistant', content, turnNumber, conversationId });
    if (delivered) world.db!.prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, conversation_id, message_id, outcome, created_at)
      VALUES (?, ?, ?, 'dashboard', 'dashboard', ?, ?, 'delivered', datetime('now', ?))`).run(`d${i}`, MAIN, turnNumber, conversationId, id, `+${i + 1} seconds`);
  });
  return turnNumber;
}
const closedBy = () => world.db!.prepare('SELECT state, result_delivery_id AS by FROM work WHERE id = ?').get(ASK);

it('holds the answer of a turn that died with the process', async () => {
  answering(['Let me look', 'The early train']);
  resetWorkingAgentsToIdleAtBoot();
  reconcileOrphanedClaims();
  expect(closedBy()).toEqual({ state: 'done', by: 'd1' });
  expect(await texts()).toEqual(['The early train']);
  expect((await summary()).unread).toBe(1);
});

it('waits for the next answer when the turn failed and the request is owed again', async () => {
  const turnNumber = answering(['Let me look', 'The early train']);
  const { conversation } = world.db!.prepare("SELECT conversation_id AS conversation FROM work WHERE id = ?").get(ASK) as { conversation: string };
  expect(settleAsksForDelivery({ agentId: MAIN, turnNumber, deliveryId: 'd1', conversationId: conversation, tool: 'dashboard', outcome: 'delivered' })).toBe(1);
  markTurnDied(MAIN, turnNumber);
  settleAsk(ASK, { agentId: MAIN, turnNumber, at: 'finalize', actorId: 'engine' });
  expect(closedBy()).toEqual({ state: 'open', by: null });
  expect(await texts()).toEqual([]);
});

it('holds nothing of a dead turn that closed no request', async () => {
  answering(['Let me look'], false);
  resetWorkingAgentsToIdleAtBoot();
  reconcileOrphanedClaims();
  expect(closedBy()).toMatchObject({ state: 'open' });
  expect(await texts()).toEqual([]);
});
