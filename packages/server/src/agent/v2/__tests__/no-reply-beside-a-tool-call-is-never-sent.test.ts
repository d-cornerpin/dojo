// "[no-reply]" beside a tool call is no word for anyone: it is never sent, and words before it go without it.
import { it, expect, beforeEach, vi } from 'vitest';
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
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

type Channel = 'imessage' | 'email';
/** One message from an approved contact, stored with the routing facts its watcher stamps, then the turn. */
async function turn(channel: Channel, script: typeof model.script): Promise<void> {
  const mail = channel === 'email';
  const sender = mail ? 'patron@example.com' : '+12025550142';
  const conversationId = resolveOrCreateConversation(AGENT, { channel, provider: mail ? 'outlook' : 'imessage', counterpartyId: sender, threadRoot: mail ? 'thread-1' : null });
  insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: 'Which colour should the door be?', conversationId, channel, senderId: sender, authorized: true });
  recordInboundMeta('in-1', { channel, accountKind: 'agent', authorized: true, sender, recipientAddress: sender, relation: 'known_contact',
    ...(mail ? { emailMessageId: 'mail-1', emailService: 'outlook', emailAccount: 'agent@example.com' } : { chatType: 'dm' }) });
  model.script.push(...script);
  await runV2Turn(AGENT);
}
/** The words queued to the contact, in order. */
const sent = (): string[] => (db().prepare("SELECT json_extract(payload_json, '$.text') AS t FROM deliveries WHERE tool IN ('auto-route', 'engine-ack') AND channel <> 'dashboard' ORDER BY rowid")
  .all() as Array<{ t: string }>).map((r) => r.t);
const askState = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;
const call = (name: string) => ({ id: `c-${name}`, name, arguments: { path: '/tmp/a.md' } });

it.each([['[no-reply]', { content: '[no-reply]' }], ['nothing', {}]])('beside a tool call, then %s: the answer is asked for and sent alone', async (_name, silent) => {
  await turn('imessage', [{ content: '[no-reply]', toolCalls: [call('file_read')] }, silent, ...('content' in silent ? [] : [{}]), { content: 'Green.' }]);
  expect(sent()).toEqual(['Green.']);
  expect(askState()).toBe('claimed');
});

it('after words beside a tool call, only the words go', async () => {
  await turn('imessage', [{ content: 'Green suits it best. [no-reply]', toolCalls: [call('file_read')] }, { content: '[no-reply]' }]);
  expect(sent()).toEqual(['Green suits it best.']);
});
