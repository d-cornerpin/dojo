// On a contact's turn a note raised on the owner's dashboard is not shown to the agent as its own latest reply: the raise
// call holds the words, and read back they made it answer the owner. On the owner's next turn the note is in view.
import { beforeAll, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../embeddings.js', async (orig) => ({ ...(await orig<object>()), queueEmbedding: () => undefined, generateEmbedding: async () => new Float32Array([1, 0, 0, 0]) }));
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('raise-view');
const { getDb } = await import('../../db/connection.js');
const { assembleContext } = await import('../assembler.js');
const { insertMessage } = await import('../message-store.js');
const { newestMessageSeq } = await import('../store.js');
const { resolveOrCreateConversation } = await import('../conversations.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { turnBoundary } = await import('../../agent/turn-state.js');

const NOTE = 'A friend asks you to a barbecue on Saturday at five.';

/** One message and the turn that picked it up. */
function turn(turnNumber: number, channel: 'dashboard' | 'imessage' | 'phone', content: string): void {
  const isOwner = channel === 'dashboard', senderId = isOwner ? 'owner' : '+15550001111';
  const conversationId = resolveOrCreateConversation(MAIN, { channel, provider: channel, counterpartyId: senderId, counterpartyName: null, threadRoot: null });
  const { id } = insertMessage({ agentId: MAIN, role: 'user', content, conversationId, channel, senderId, authorized: true });
  const live = openTurnContext(MAIN);
  live.turnNumber = turnNumber;
  live.address = { kind: 'person', isOwner, senderId, inboundChannel: channel, deliveryChannel: channel, routed: !isOwner, name: 'Friend' } as never;
  live.root = { kind: 'ask', id, sourceMessageId: id, conversationId };
  turnBoundary.set(MAIN, newestMessageSeq(MAIN)!);
}
const view = async (): Promise<string> => JSON.stringify((await assembleContext(MAIN, 'm')).messages);

beforeAll(() => {
  getDb().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'none')").run();
  getDb().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
});

it.each([['imessage', 1], ['phone', 3]] as const)('by %s: the note is out of view for the rest of the turn that posted it, and in view on the next turn of the owner', async (channel, n) => {
  const note = `${NOTE} It came by ${channel}.`;
  turn(n, channel, 'Can you come on Saturday?');
  await text(MAIN, 'raise', { topic: `barbecue by ${channel}`, decision: 'tell', channel: 'dashboard', why: 'they wait for an answer', message: note });
  expect(await view()).toContain('Can you come on Saturday?');
  expect(await view()).not.toContain(note);
  endTurnContext(MAIN);

  turn(n + 1, 'dashboard', 'Yes, tell them I will come.');
  expect(await view()).toContain(note);
  endTurnContext(MAIN);
});
