// A Teams send names a chat by its id: it is filed with the conversation that chat's messages came into.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../microsoft/auth.js', async (orig) => ({ ...(await orig<object>()), getValidAccessTokenForAccount: async () => 'token' }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { clearPlatformConfigCache } from '../../../config/platform.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { executeTool } from '../../tools/index.js';
import { endTurnContext, openTurnContext } from '../../turn-context.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { terminalDeliveryForTurn } from '../answered-edge.js';
import { conversationFor } from '../deliveries.js';
import { runV2Turn } from '../loop.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

const PAT = 'pat@example.org', SAM = 'sam@example.org', DM = '19:pat-direct@thread.v2', GROUP = '19:Group@thread.v2';
const inChat = (person: string, chat: string, agent = AGENT) => resolveOrCreateConversation(agent, { channel: 'teams', provider: 'teams', counterpartyId: person, threadRoot: chat })!;
const at = (id: string, when: string) => db().prepare('UPDATE conversations SET last_message_at = ? WHERE id = ?').run(when, id);
const rows = () => db().prepare('SELECT COUNT(*) FROM conversations').pluck().get();
const last = () => db().prepare("SELECT outcome, conversation_id AS conv, recipient_id AS recipient FROM deliveries WHERE tool = 'teams_send_message' ORDER BY rowid DESC LIMIT 1").get() as { outcome: string; conv: string; recipient: string };
let posted: string[] = [];

beforeEach(() => {
  freshDesk(runMigrations);
  clearPlatformConfigCache();
  db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, enabled, connected, send_email) VALUES ('agent', 'agent', 1, 'agent@example.com', 1, 1, 1)").run();
  posted = [];
  vi.stubGlobal('fetch', async (u: string) => { posted.push(String(u)); return new Response(JSON.stringify({ id: 'sent-1' }), { status: 201, headers: { 'content-type': 'application/json' } }); });
});
afterEach(() => { endTurnContext(AGENT); vi.unstubAllGlobals(); });

/** The owner asks on the dashboard; the agent writes in this chat with the real tool. */
async function sendFromTheDashboard(chat: string): Promise<ReturnType<typeof last>> {
  expect((await submitUserMessage(AGENT, 'Tell them it was $42.')).ok).toBe(true);
  model.script.push({ toolCalls: [{ id: `c${Math.random()}`, name: 'teams_send_message', arguments: { chat_id: chat, message: 'It was $42.' } }] }, { content: 'Done.' });
  await runV2Turn(AGENT);
  return last();
}

describe('a Teams send is filed with the chat it went to', () => {
  it('a direct chat, whatever else the same person writes in', async () => {
    const dm = inChat(PAT, DM), group = inChat(PAT, GROUP);
    at(group, '2099-01-01 00:00:00');   // the group is the busier one
    expect(await sendFromTheDashboard(DM)).toEqual({ outcome: 'delivered', conv: dm, recipient: DM });
    expect(posted.some((u) => u.includes(encodeURIComponent(DM)) || u.includes(DM))).toBe(true);
  });

  it('a group: with whoever wrote there last, never with a chat outside the group', async () => {
    const pat = inChat(PAT, GROUP), sam = inChat(SAM, GROUP), samAlone = inChat(SAM, DM);
    at(pat, '2026-01-02 00:00:00'); at(sam, '2026-01-01 00:00:00'); at(samAlone, '2099-01-01 00:00:00');
    expect((await sendFromTheDashboard(GROUP)).conv).toBe(pat);
    at(sam, '2026-01-03 00:00:00');
    expect((await sendFromTheDashboard(GROUP)).conv).toBe(sam);
  });

  it('a chat nobody wrote in yet opens a record of its own', async () => {
    const dm = inChat(PAT, DM);
    const sent = await sendFromTheDashboard('19:new-direct@thread.v2');
    expect(sent.outcome).toBe('delivered');
    expect(sent.conv).not.toBe(dm);
  });

  it('another agent\'s conversation in the chat is not taken', () => {
    const other = inChat(PAT, DM, 'another-agent');
    expect(conversationFor({ agentId: AGENT, tool: 't', channel: 'teams', recipientId: DM, outcome: 'delivered' })).not.toBe(other);
  });

  it('a named conversation wins, and other channels do not look at chats', () => {
    const dm = inChat(PAT, DM), sam = inChat(SAM, GROUP), before = rows();
    expect(conversationFor({ agentId: AGENT, tool: 't', channel: 'teams', recipientId: DM, conversationId: sam, outcome: 'delivered' })).toBe(sam);
    expect(rows()).toBe(before);
    for (const channel of ['imessage', 'sms', 'email'] as const) expect(conversationFor({ agentId: AGENT, tool: 't', channel, recipientId: DM, outcome: 'delivered' })).not.toBe(dm);
  });
});

describe('on a turn no person started (a due promise)', () => {
  const onAPromiseIn = async (conversationId: string, chat: string) => {
    Object.assign(openTurnContext(AGENT), { turnNumber: 7, root: { kind: 'ask', id: 'ask-1', sourceMessageId: null, conversationId } });
    const r = await executeTool(AGENT, { id: 'c1', name: 'teams_send_message', arguments: { chat_id: chat, message: 'It was $42.' } } as never);
    expect(JSON.stringify(r)).toContain('Teams message sent');
    return last().conv;
  };
  const dashboard = () => resolveOrCreateConversation(AGENT, { channel: 'dashboard', provider: null, counterpartyId: 'owner', threadRoot: null })!;

  it('a promise made in the chat stays there', async () => {
    const pat = inChat(PAT, GROUP), sam = inChat(SAM, GROUP);
    at(sam, '2099-01-01 00:00:00');
    expect(await onAPromiseIn(pat, GROUP)).toBe(pat);
  });

  it('a promise made on the dashboard: the send is the contact\'s', async () => {
    const dm = inChat(PAT, DM);
    expect(await onAPromiseIn(dashboard(), DM)).toBe(dm);
  });

  it('a promise made to one contact: a send in another\'s chat is the other\'s', async () => {
    const dm = inChat(PAT, DM), sam = inChat(SAM, '19:sam-direct@thread.v2');
    expect(await onAPromiseIn(dm, '19:sam-direct@thread.v2')).toBe(sam);
    // What marks the first contact's promise kept looks for a delivery of the turn in their conversation.
    const turn = db().prepare("SELECT turn_number FROM deliveries WHERE tool = 'teams_send_message'").pluck().get() as number;
    expect(terminalDeliveryForTurn(AGENT, turn, sam)).not.toBeNull();
    expect(terminalDeliveryForTurn(AGENT, turn, dm)).toBeNull();
  });

  /** The owner has written to the agent in this direct chat. */
  const ownersChat = (chat: string) => {
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('teams_approved_senders', ?)").run(JSON.stringify([{ address: 'owner@example.com', name: 'Morgan', is_primary: true }]));
    insertInboundMessageIfAbsent({ id: 'o-1', agentId: AGENT, role: 'user', content: 'Hello', channel: 'teams', senderId: 'owner@example.com', authorized: true, conversationId: inChat('owner@example.com', chat),
      inboundMeta: JSON.stringify({ channel: 'teams', sender: 'owner@example.com', chatId: chat, chatType: 'dm', accountKind: 'agent', authorized: true, relation: 'owner' }) } as never);
  };

  it('a promise made to the owner: a send in the owner\'s own chat stays with it', async () => {
    ownersChat(DM);
    const board = dashboard();
    expect(await onAPromiseIn(board, DM)).toBe(board);
  });

  it('a promise made to the owner in a group: a send in the owner\'s own chat stays with it', async () => {
    db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, enabled, connected) VALUES ('user', 'user', 1, 'owner@example.com', 1, 1)").run();
    ownersChat(DM);
    const group = inChat('owner@example.com', GROUP);
    expect(await onAPromiseIn(group, DM)).toBe(group);
  });
});
