// The line a person gets while a change is made (a send, a save) goes only once it is known to have worked.
import { it, expect, beforeEach, vi } from 'vitest';

const tool = vi.hoisted(() => ({ fails: false, sentWhileRunning: [] as string[][], sent: (): string[] => [] }));
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => ({
  ...(await import('./helpers/scripted-turn.js')).toolsMock(await orig()),
  executeTool: async (_agentId: string, tc: { id: string; name: string }) => {
    tool.sentWhileRunning.push(tool.sent());
    return (await import('../../tool-outcome.js')).classifyToolResult(
      { toolCallId: tc.id, name: tc.name, content: tool.fails ? 'Error: the mail server refused the message.' : 'done', isError: tool.fails } as never);
  },
}));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { turnContext } from '../../turn-context.js';
import { recordInboundMeta } from '../inbound-channel.js';
import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

const sender = '+12025550142';
/** The words queued to the contact, in order. */
const sent = (): string[] => (db().prepare("SELECT json_extract(payload_json, '$.text') AS t FROM deliveries WHERE tool IN ('auto-route', 'engine-ack') AND channel <> 'dashboard' ORDER BY rowid")
  .all() as Array<{ t: string }>).map((r) => r.t);
const LINE = 'I sent the email to Kim.';

beforeEach(() => {
  freshDesk(runMigrations);
  Object.assign(tool, { fails: false, sentWhileRunning: [], sent });
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: '+12025550100', name: 'Sam', is_primary: true }, { address: sender, name: 'Patron' }]));
  clearPlatformConfigCache();
});

/** A contact's text; the first answer writes `LINE` beside `call` after the start line has fallen due. */
async function turn(call: { id: string; name: string; arguments: Record<string, unknown> }, last: string): Promise<void> {
  const conversationId = resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: 'imessage', counterpartyId: sender, threadRoot: null });
  insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: 'Please email Kim.', conversationId, channel: 'imessage', senderId: sender, authorized: true });
  recordInboundMeta('in-1', { channel: 'imessage', accountKind: 'agent', authorized: true, sender, recipientAddress: sender, relation: 'known_contact', chatType: 'dm' });
  model.script.push({ content: LINE, toolCalls: [call], during: () => { turnContext(AGENT)!.startAckSteerRequested = true; } }, { content: last });
  await runV2Turn(AGENT);
}
const send = { id: 'c-1', name: 'gmail_send', arguments: { to: 'kim@example.com' } };

// The iMessage send runs a program of its own to do the sending; it is a send all the same.
const text = { id: 'c-1', name: 'imessage_send', arguments: { to: '+12025550100', message: 'Hello Kim.' } };

it.each([send, text])('$name that works: the line is not out while it runs, and goes after it', async (call) => {
  await turn(call, '[no-reply]');
  expect(tool.sentWhileRunning[0]).toEqual([]);
  expect(sent()).toEqual([LINE]);
});

it.each([send, text])('$name that fails: the line never goes', async (call) => {
  tool.fails = true;
  await turn(call, 'The message to Kim could not be sent.');
  expect(sent()).not.toContain(LINE);
});

it('a plain read: the line is out before the read runs', async () => {
  await turn({ id: 'c-1', name: 'file_read', arguments: { path: '/tmp/a.md' } }, '[no-reply]');
  expect(tool.sentWhileRunning[0]).toEqual([LINE]);
});
