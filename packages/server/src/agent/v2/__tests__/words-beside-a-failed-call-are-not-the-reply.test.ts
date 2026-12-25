// Words written beside a call that then failed may claim it worked: they are never sent as the reply.
import { it, expect, beforeEach, vi } from 'vitest';
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => ({
  ...(await import('./helpers/scripted-turn.js')).toolsMock(await orig()),
  executeTool: async (_agentId: string, tc: { id: string; name: string }) => (await import('../../tool-outcome.js'))
    .classifyToolResult({ toolCallId: tc.id, name: tc.name, content: 'Error: the mail server refused the message.', isError: true } as never),
}));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { recordInboundMeta } from '../inbound-channel.js';
import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

const setConfig = (key: string, value: unknown): void => {
  db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
};
beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, connected, watch_email, send_email) VALUES ('ms-agent', 'agent', 0, 'agent@example.com', 1, 1, 1)").run();
  setConfig('outlook_approved_senders_ms-agent', [{ address: 'patron@example.com' }]);
  setConfig('imessage_approved_senders', [{ address: '+12025550100', name: 'Sam', is_primary: true }, { address: '+12025550142', name: 'Patron' }]);
  clearPlatformConfigCache();
});

/** One iMessage from an approved contact, stored with the routing facts its watcher stamps, then the turn. */
async function turn(script: typeof model.script): Promise<void> {
  const sender = '+12025550142';
  const conversationId = resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: 'imessage', counterpartyId: sender, threadRoot: null });
  insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: 'Which colour should the door be?', conversationId, channel: 'imessage', senderId: sender, authorized: true });
  recordInboundMeta('in-1', { channel: 'imessage', accountKind: 'agent', authorized: true, sender, recipientAddress: sender, relation: 'known_contact', chatType: 'dm' });
  model.script.push(...script);
  await runV2Turn(AGENT);
}
/** The words queued to the contact, in order. */
const sent = (): string[] => (db().prepare("SELECT json_extract(payload_json, '$.text') AS t FROM deliveries WHERE tool IN ('auto-route', 'engine-ack') AND channel <> 'dashboard' ORDER BY rowid")
  .all() as Array<{ t: string }>).map((r) => r.t);

it('a send fails beside "I sent it", then [no-reply]: the answer is asked for, with the failure in view', async () => {
  await turn([{ content: 'I sent the email to Kim.', toolCalls: [{ id: 'c-1', name: 'gmail_send', arguments: { to: 'kim@example.com' } }] },
    { content: '[no-reply]' }, { content: 'The email to Kim could not be sent.' }]);
  expect(sent()).toEqual(['The email to Kim could not be sent.']);
});

it.each([
  ['a failed memory save', 'I saved it to memory.', { id: 'c-1', name: 'vault_remember', arguments: { content: 'blue door' } }],
  ['a failed file share', 'I have attached the report.', { id: 'c-1', name: 'share_file', arguments: { path: '/tmp/report.pdf' } }],
  ['a failed message to another agent', 'I asked the helper to do it.', { id: 'c-1', name: 'send_to_agent', arguments: { agent: 'helper', message: 'paint it' } }],
])('words beside %s are not sent', async (_what, claim, call) => {
  const answer = { content: 'That did not work.' };
  await turn([{ content: claim, toolCalls: [call] }, { content: '[no-reply]' }, answer, answer]); // a rejected save is also checked once
  expect(sent()).toEqual(['That did not work.']);
});

it('words beside a send the engine holds back are not the reply', async () => {
  setConfig('primary_agent_id', 'someone-else'); // a helper's send with a template placeholder is held once
  await turn([{ content: 'I sent it.', toolCalls: [{ id: 'c-1', name: 'imessage_send', arguments: { recipient: '+12025550100', message: 'Hi [name]' } }] },
    { content: '[no-reply]' }, { content: 'It has not gone yet.' }]);
  const replies = db().prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'assistant' AND content NOT LIKE '[{%'").all(AGENT);
  expect(replies).toEqual([{ content: 'It has not gone yet.' }]);
});
