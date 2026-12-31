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
const { openTurnContext, endTurnContext, turnContext } = await import('../../agent/turn-context.js');
const { startTurn } = await import('../../agent/v2/turn-record.js');
const { turnBoundary } = await import('../../agent/turn-state.js');

const NOTE = 'A friend asks you to a barbecue on Saturday at five.';

/** One message and the turn that picked it up; with `again`, a new turn on that earlier message. Returns the message. */
function turn(channel: 'dashboard' | 'imessage' | 'phone', content: string, again?: string): string {
  const isOwner = channel === 'dashboard', senderId = isOwner ? 'owner' : '+15550001111';
  const conversationId = resolveOrCreateConversation(MAIN, { channel, provider: channel, counterpartyId: senderId, counterpartyName: null, threadRoot: null });
  const id = again ?? insertMessage({ agentId: MAIN, role: 'user', content, conversationId, channel, senderId, authorized: true }).id;
  const live = openTurnContext(MAIN);
  live.address = { kind: 'person', isOwner, senderId, inboundChannel: channel, deliveryChannel: channel, routed: !isOwner, name: 'Friend' } as never;
  live.conversationId = conversationId;
  live.root = { kind: 'ask', id, sourceMessageId: id, conversationId };
  live.turnNumber = startTurn({ agentId: MAIN, kind: 'user', subjectKind: 'conv', subjectId: conversationId, rootKind: 'ask', rootId: id, sourceMessageId: id, convKey: conversationId });
  turnBoundary.set(MAIN, newestMessageSeq(MAIN)!);
  return id;
}
const view = async (): Promise<string> => JSON.stringify((await assembleContext(MAIN, 'm')).messages);

beforeAll(() => {
  getDb().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'none')").run();
  getDb().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: '+15550001111', name: 'Friend', is_primary: false, sharing_level: 'open_book' }]));
});

it.each(['imessage', 'phone'] as const)('by %s: the note is out of view for the turn that posted it, also when that turn is started again, and in view on the next turn of the owner', async (channel) => {
  const note = `${NOTE} It came by ${channel}.`;
  const args = { topic: `barbecue by ${channel}`, decision: 'tell', channel: 'dashboard', why: 'they wait for an answer', message: note, needs_reply: false };
  const asked = turn(channel, 'Can you come on Saturday?');
  const live = turnContext(MAIN)!;
  const own = { agentId: MAIN, turnNumber: live.turnNumber, conversationId: live.root!.conversationId };
  insertMessage({ ...own, role: 'assistant', content: JSON.stringify([{ type: 'tool_use', id: `raise-${channel}`, name: 'raise', input: args }]) });
  insertMessage({ ...own, role: 'tool', content: JSON.stringify([{ type: 'tool_result', tool_use_id: `raise-${channel}`, content: await text(MAIN, 'raise', args) }]) });
  expect((await view()).split(note)).toHaveLength(2);   // once, in the raise call itself
  endTurnContext(MAIN);

  turn(channel, '', asked);
  expect((await view()).split(note)).toHaveLength(2);
  endTurnContext(MAIN);

  turn('dashboard', 'Yes, tell them I will come.');
  expect((await view()).split(note)).toHaveLength(3);
  endTurnContext(MAIN);
});
