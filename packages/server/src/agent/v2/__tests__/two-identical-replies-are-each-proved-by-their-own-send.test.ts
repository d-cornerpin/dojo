// Two queued replies of one conversation hold the same words, and the second fails on its first try. The send of the
// first never proves the second: it goes again. When the second did go and only its answer was lost, it does not.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../channel-auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), mayAnswer: () => true }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../twilio/auth.js', () => ({ getDefaultFromNumber: () => '+12025550116', isSmsEnabled: () => true, getTwilioCreds: () => ({ sid: 'AC1', token: 't' }) }));
/** What each provider holds as sent, and how each send in turn ends. */
const provider = vi.hoisted(() => ({ held: [] as Array<{ id: string; at: number }>, ends: [] as Array<'ok' | 'fails' | 'answer lost'>, sends: 0 }));
const send = vi.hoisted(() => (): string | null => {
  const end = provider.ends[provider.sends++] ?? 'ok';
  const id = `sent-${provider.sends}`;
  if (end !== 'fails') provider.held.push({ id, at: Date.now() });
  return end === 'ok' ? id : null;
});
vi.mock('../../../services/imessage-sent-check.js', () => ({
  messagesVerdictSince: (_to: string, _words: string, since: number) => ({ state: provider.held.some((m) => m.at >= since) ? 'sent' : 'unknown' }),
}));
vi.mock('../../tools/index.js', () => ({ executeTool: async (agentId: string, call: { name: string }) => {
  const id = send();
  if (id === null) return { kind: 'failed', result: { content: 'Error: timed out' } };
  (await import('../../../receipts/store.js')).writeToolReceipt({ agentId, tool: call.name, tier: 1, verified: true, basis: 'provider-id', providerId: id, recipient: 'kim@example.com' });
  return { kind: 'applied', result: { content: 'Reply sent' } };
} }));
vi.mock('../../../google/accounts.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), resolveGoogleAccountForTool: () => ({ account: { id: 'g1' } }) }));
vi.mock('../../../google/client.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), googleRead: async (url: string) => ({ ok: true, data: url.includes('/threads/')
  ? { messages: provider.held.map((m) => ({ id: m.id, labelIds: ['SENT'], internalDate: String(m.at), snippet: WORDS })) } : { threadId: 't1' } }) }));
vi.mock('../../../microsoft/accounts.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), resolveMicrosoftAccountForTool: () => ({ account: { id: 'm1' } }) }));
vi.mock('../../../microsoft/client.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), msGraphRead: async (url: string) => ({ ok: true, data: url.includes('sentitems')
  ? { value: provider.held.map((m) => ({ internetMessageId: m.id, sentDateTime: new Date(m.at).toISOString(), bodyPreview: WORDS })) } : { conversationId: 'c1' } }) }));

import { runMigrations } from '../../../db/migrations.js';
import { queueReply } from '../deliveries.js';
import { deliverDueReplies, type ReplyAddress } from '../channel-sender.js';
import { freshReplyDb, imessage, replyRows, testDb, AGENT, PERSON, T0 } from './helpers/reply-sender.js';

const WORDS = 'Done, it is on the calendar.';
const mail = (service: 'gmail' | 'outlook'): ReplyAddress => ({ channel: 'email', to: 'kim@example.com', messageId: 'm1', service, account: null, fromOwner: false });
const DOORS: Array<[string, ReplyAddress]> = [
  ['iMessage', { channel: 'imessage', to: PERSON }], ['SMS', { channel: 'sms', to: PERSON, from: null }], ['Gmail', mail('gmail')], ['Outlook', mail('outlook')],
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  freshReplyDb(runMigrations);
  Object.assign(provider, { held: [], ends: [], sends: 0 });
  // A send takes a moment, so the next one starts later.
  imessage.send.mockImplementation(async () => { const id = send(); vi.setSystemTime(Date.now() + 10); return id !== null; });
  vi.stubGlobal('fetch', async (_url: string, init?: { method?: string }) => {
    if (init?.method !== 'POST') return new Response(JSON.stringify({ messages: provider.held.map((m) => ({ sid: m.id, body: WORDS, status: 'sent', date_created: new Date(m.at).toUTCString() })) }));
    const id = send();
    if (id === null) throw new Error('the connection dropped before the answer');
    return new Response(JSON.stringify({ sid: id, status: 'sent' }));
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** Both replies are tried once, `second` being how the second's send ends; then the second is tried again. */
async function bothTried(address: ReplyAddress, second: 'fails' | 'answer lost'): Promise<void> {
  provider.ends = ['ok', second];
  const root = { kind: 'ask' as const, id: 'ask-1', sourceMessageId: null, conversationId: 'conv-1' };
  for (let i = 0; i < 2; i++) queueReply({ agentId: AGENT, turnNumber: 1, root, text: WORDS, address });
  testDb().prepare("UPDATE deliveries SET next_attempt_at = ?, conversation_id = 'conv-1', created_at = datetime(?, 'unixepoch')").run(T0, T0 / 1000);
  await deliverDueReplies(T0);
  expect(replyRows()).toMatchObject([{ outcome: 'delivered' }, { outcome: 'pending', attempts: 1 }]);
  vi.setSystemTime(T0 + 30_100);
  await deliverDueReplies(T0 + 30_100);
  expect(replyRows()).toMatchObject([{ outcome: 'delivered' }, { outcome: 'delivered', attempts: 2 }]);
}

describe.each(DOORS)('two replies with the same words by %s', (_name, address) => {
  it('the second, which did not go, is sent again', async () => {
    await bothTried(address, 'fails');
    expect(provider.sends).toBe(3);
  });

  it('the second, which went with its answer lost, is not sent again', async () => {
    await bothTried(address, 'answer lost');
    expect(provider.sends).toBe(2);
  });
});
