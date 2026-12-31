// Scripted turns and real send tools. A stand-in answers each provider request.
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../google/auth.js', async (orig) => ({ ...(await orig<object>()), getValidAccessTokenForAccount: async () => 'token' }));
vi.mock('../../microsoft/auth.js', async (orig) => ({ ...(await orig<object>()), getValidAccessTokenForAccount: async () => 'token' }));
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import '../../agent/tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import { runV2Turn } from '../../agent/v2/loop.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runMigrations } from '../../db/migrations.js';
import { submitUserMessage } from '../../gateway/routes/chat.js';
import { homeDir } from '../../home.js';
import { resolveOrCreateConversation } from '../../memory/conversations.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { listActivity } from '../../services/activity.js';
import { setTwilioCredentials, updateTwilioSettings, upsertTwilioNumber } from '../../twilio/auth.js';
import { AGENT, db, freshDesk, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { insertInboundMessageIfAbsent } from '../ask-title.js';

const NUMBER = '+12025550199', MAIL = 'owner@example.com';
let calls = 0;

type Way = keyof typeof CONTACT;
const asked = () => listActivity({ filter: 'yours', q: '', before: null }).items.map((i) => [...i.asks!.questions, i.asks!.channel]);
const later = () => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2000 });

beforeEach(() => {
  freshDesk(runMigrations);
  clearPlatformConfigCache();
  setTwilioCredentials('AC1', 'token');
  updateTwilioSettings({ enabled: true, smsEnabled: true });
  upsertTwilioNumber('+12025550119', { isDefault: true, smsEnabled: true });
  for (const [id, kind, email] of [['agent', 'agent', 'agent@example.com'], ['user', 'user', MAIL]]) for (const table of ['google_accounts', 'microsoft_accounts'])
    db().prepare(`INSERT INTO ${table} (id, kind, position, email, enabled, connected, send_email) VALUES (?, ?, 1, ?, 1, 1, 1)`).run(id, kind, email);
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ sid: 'S1', id: 'sent-1', threadId: 't-1' }), { status: 201, headers: { 'content-type': 'application/json' } }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const askIdOf = async (m: string) => (await import('../store.js')).askIdForMessage(m);
// The contact's address, his conversation as his own watcher files it, and the send tool the agent has for him there.
const P = '+12025550177', PM = 'patron@example.org', PC = '19:patron-chat';
const CONTACT = {
  imessage: { sender: P, his: { provider: 'imessage', counterpartyId: P, threadRoot: null }, meta: { recipientAddress: P }, sends: [['imessage_send', { recipient: P, message: 'The total was $42.' }]] },
  sms: { sender: P, his: { provider: 'twilio', counterpartyId: P, threadRoot: null }, meta: { smsFromNumber: P, smsToNumber: '+12025550119', recipientAddress: P }, sends: [['sms_send', { to: P, body: 'The total was $42.' }]] },
  teams: { sender: PM, his: { provider: 'teams', counterpartyId: PM, threadRoot: PC }, meta: { chatId: PC, recipientAddress: PM }, sends: [['teams_send_message', { chat_id: PC, message: 'The total was $42.' }]] },
  email: { sender: PM, his: { provider: 'gmail', counterpartyId: PM, threadRoot: 't-1' }, meta: { emailMessageId: 'mail-1', emailService: 'gmail', emailAccount: 'agent@example.com', emailSubject: 'Receipt', chatType: undefined, relation: undefined }, sends: [['gmail_reply', { message_id: 'mail-1', body: 'The total was $42.' }], ['gmail_send', { to: PM, subject: 'Receipt', body: 'The total was $42.' }]] },
} as const;
const CASES = (Object.keys(CONTACT) as Way[]).flatMap((w) => CONTACT[w].sends.map((s) => [w, s[0], s[1]] as const));

it.each(CASES)('a contact on %s: the real %s records the follow-up in its own conversation', async (way, tool, args) => {
  const c = CONTACT[way];
  const both = (a: string, b: string) => JSON.stringify([{ address: a, name: 'Householder', is_primary: true }, { address: b, name: 'Patron' }]);
  const set = db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
  set.run('imessage_approved_senders', both(NUMBER, P)); set.run('twilio_sms_approved_senders', both(NUMBER, P));
  set.run('teams_approved_senders', both(MAIL, PM)); set.run('gmail_approved_senders_agent', both(MAIL, PM));
  clearPlatformConfigCache();
  // The mail he wrote, as Gmail gives it back to gmail_reply; a new mail starts a thread of its own.
  const standIn = globalThis.fetch;
  vi.stubGlobal('fetch', async (u: string, o?: RequestInit) => String(u).includes('/messages/mail-1')
    ? new Response(JSON.stringify({ id: 'mail-1', threadId: 't-1', payload: { headers: [{ name: 'From', value: PM }, { name: 'To', value: 'agent@example.com' }, { name: 'Subject', value: 'Receipt' }, { name: 'Message-ID', value: '<1@example.org>' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    : standIn(u, o));
  const conversationId = resolveOrCreateConversation(AGENT, { channel: way, ...c.his });
  insertInboundMessageIfAbsent({ id: 'q-in', agentId: AGENT, role: 'user', content: 'What was the total?', channel: way, senderId: c.sender, authorized: true, conversationId,
    inboundMeta: JSON.stringify({ channel: way, sender: c.sender, chatType: 'dm', accountKind: 'agent', authorized: true, relation: 'known_contact', ...c.meta }) } as never);
  const step = (name: string, a: object) => ({ toolCalls: [{ id: `c${++calls}`, name, arguments: { ...a } }] });
  model.script.push(step('raise', { topic: 'Amount', why: 'A contact asks', decision: 'tell', channel: 'dashboard', message: 'What was the total?', needs_reply: true }),
    { content: 'I could not find it. I asked the owner.' });
  await runV2Turn(AGENT);
  const d = db().prepare("SELECT id, outcome, conversation_id AS conv, channel FROM deliveries WHERE tool = 'auto-route' ORDER BY rowid DESC LIMIT 1").get() as { id: string; outcome: string; conv: string; channel: string };
  const { resolvePendingDelivery } = await import('../../agent/v2/deliveries.js');
  if (d?.outcome === 'pending') resolvePendingDelivery(d.id, { outcome: 'delivered' });
  const ask = await askIdOf('q-in');
  const state = () => db().prepare('SELECT state FROM work WHERE id = ?').pluck().get(ask);
  expect({ d: d?.channel, same: d?.conv === conversationId, state: state() }, 'the interim reply closes the request on delivery').toEqual({ d: way, same: true, state: 'done' });
  const card = listActivity({ filter: 'yours', q: '', before: null }).items[0].id;
  later();
  expect((await submitUserMessage(AGENT, 'You may tell them it was $42.', undefined, null, undefined, card)).ok).toBe(true);
  model.script.push(step(tool, args), { content: 'Done.' });
  await runV2Turn(AGENT);
  const sent = db().prepare('SELECT outcome, conversation_id AS conversation, payload_json AS payload FROM deliveries WHERE tool = ? ORDER BY rowid DESC LIMIT 1')
    .get(tool) as { outcome: string; conversation: string; payload: string };
  const last = db().prepare("SELECT content FROM messages WHERE role = 'tool' ORDER BY seq DESC LIMIT 1").pluck().get();
  expect(sent?.outcome, String(last)).toBe('delivered');
  if (tool !== 'gmail_send') expect(sent.conversation).toBe(conversationId);
  else expect(sent.conversation).not.toBe(conversationId);  // new mail starts another thread
  expect(JSON.parse(sent.payload).text).toContain('The total was $42.');
  expect([state(), asked()]).toEqual(['done', []]);
});

it('a plain answer by text clears an explicitly assigned question sent through the real tool', async () => {
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: NUMBER, name: 'Householder', is_primary: true }]));
  clearPlatformConfigCache();
  const send = (id: string, words: string) => insertInboundMessageIfAbsent({
    id, agentId: AGENT, role: 'user', content: words, channel: 'imessage', senderId: NUMBER, authorized: true,
    inboundMeta: JSON.stringify({ channel: 'imessage', sender: NUMBER, recipientAddress: NUMBER, accountKind: 'agent', authorized: true, relation: 'owner' }),
    conversationId: resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: 'imessage', counterpartyId: NUMBER, threadRoot: null }),
  } as never);
  send('in-1', 'Can you book a table?');
  const title = 'Which evening suits you?';
  model.script.push({ toolCalls: [{ id: 'q1', name: 'work_open', arguments: { kind: 'task', assigned_to: 'user', title } }] },
    { toolCalls: [{ id: 'q2', name: 'imessage_send', arguments: { recipient: NUMBER, message: title } }] }, { content: '[no-reply]' });
  await runV2Turn(AGENT);
  const last = db().prepare("SELECT content FROM messages WHERE role = 'tool' ORDER BY seq DESC LIMIT 1").pluck().get();
  expect(db().prepare("SELECT outcome FROM deliveries WHERE tool = 'imessage_send'").pluck().get(), String(last)).toBe('delivered');
  expect(asked()).toEqual([[title, 'imessage']]);
  later();
  send('in-2', 'Tuesday at three');
  model.script.push({ content: 'Booked.' });
  await runV2Turn(AGENT);
  expect(asked()).toEqual([]);
});
