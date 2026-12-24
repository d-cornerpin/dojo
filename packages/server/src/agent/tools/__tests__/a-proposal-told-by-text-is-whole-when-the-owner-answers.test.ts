// A look tells the owner by text what it would send. His "yes, send it" has to reach the agent with those words whole
// in the request, whichever channel he answers on; an older text stays cut. A cut quote says so.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../services/imessage-run.js', async (orig) => ({
  ...(await orig<object>()), getImsgPath: () => '/stand-in/imsg', runMessagesProgram: async () => '',
}));
vi.mock('../../../services/imessage-health.js', async (orig) => ({ ...(await orig<object>()), messagesReadNow: () => true }));
await import('../../../services/capability-registry.js');
const bridge = await vi.importActual<typeof import('../../../services/imessage-bridge.js')>('../../../services/imessage-bridge.js');
const status = bridge.getIMBridgeStatus;
vi.spyOn(bridge, 'getIMBridgeStatus').mockImplementation(() => ({ ...status(), running: true, enabled: true, connected: true }));
const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { text } = await scratchDojo('look-proposal');
const { getDb } = await import('../../../db/connection.js');
const { openTurnContext } = await import('../../turn-context.js');
const { insertEngineEventIfAbsent } = await import('../../../memory/message-store.js');
const { conversationFor } = await import('../../v2/deliveries.js');
const { injectAndRecord } = await import('../../v2/steps/call-llm/pre-call-injections.js');
const { initState, advance } = await import('../../v2/state.js');
await import('../../../prompt/registry/entries.js');

const OWNER_PHONE = '+15550009999';
const words = (name: string) => `${name} start. ${'and then some more of the draft. '.repeat(27)}${name} end.`;
const OLDER = words('older'), NEWER = words('newer');

beforeEach(async () => {
  const db = getDb();
  for (const t of ['messages', 'deliveries', 'tool_receipts']) db.prepare(`DELETE FROM ${t}`).run();
  const set = db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
  set.run('owner_name', 'Owner');
  set.run('imessage_approved_senders', JSON.stringify([{ address: OWNER_PHONE, name: 'Owner', is_primary: true }]));
  const page = insertEngineEventIfAbsent({ agentId: MAIN, content: 'page', originIntent: 'look' as never, work: null });
  for (const [turnNumber, message] of [[1, OLDER], [2, NEWER]] as const) {
    Object.assign(openTurnContext(MAIN), { turnNumber, triggerMessageId: page!.id });
    await text(MAIN, 'imessage_send', { recipient: OWNER_PHONE, message });
    if (turnNumber === 1) db.prepare("UPDATE deliveries SET created_at = datetime('now', '-1 hour')").run();
  }
});

/** What the model is handed, past the history, when the owner answers on this channel. */
async function requestFor(channel: 'imessage' | 'dashboard'): Promise<string> {
  const senderId = channel === 'imessage' ? OWNER_PHONE : null;
  const conversationId = conversationFor({ agentId: MAIN, tool: 'x', channel, recipientId: senderId, outcome: 'delivered' });
  const messages = [{ role: 'user' as const, content: 'yes, send it' }];
  await injectAndRecord(advance(initState({
    agentId: MAIN, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'test', turnNumber: 3, triggeredByIMessage: channel === 'imessage',
    triggeredByA2AReplyIntent: null, lastUserMessageContent: 'yes, send it', lastUserMessageId: null, inboundChannel: null, inboundContext: null,
  }), { loopCount: 1 }), {
    agentId: MAIN, turnNumber: 3, modelId: 'test', messages, systemPrompt: '', ctx: {} as never, mctx: {} as never, volatileFrom: 1,
    counterparty: { kind: 'user', relation: 'owner', name: 'Owner', channel, senderId, threadId: null, senderIsAgent: false },
    steerAwaitingConfirm: null, turnCtx: { agentId: MAIN, root: { conversationId } } as never, db: getDb(),
  });
  return messages.map((m) => m.content).join('\n');
}

describe('a long proposal the owner was texted', () => {
  it('is whole in the request when he answers by text, and the older one is cut', async () => {
    const request = await requestFor('imessage');
    expect(request).toContain(NEWER);
    expect(request).toContain('older start.');
    expect(request).not.toContain('older end.');
    expect(request).toContain(`"${OLDER.slice(0, 299)}…"`);
  });

  it('ends in a mark when it is longer than a text may be, so it never passes for whole', async () => {
    const long = `${'a long draft that goes on and on. '.repeat(60)}long end.`;
    Object.assign(openTurnContext(MAIN), { turnNumber: 2, triggerMessageId: null });
    getDb().prepare("UPDATE deliveries SET created_at = datetime('now', '-1 hour')").run();
    await text(MAIN, 'imessage_send', { recipient: OWNER_PHONE, message: long });
    const request = await requestFor('imessage');
    expect(request).toContain(`${long.slice(0, 1599)}…"`);
    expect(request).not.toContain('long end.');
  });

  it('is whole in the request when he answers on the dashboard', async () => {
    expect(await requestFor('dashboard')).toContain(NEWER);
  });
});
