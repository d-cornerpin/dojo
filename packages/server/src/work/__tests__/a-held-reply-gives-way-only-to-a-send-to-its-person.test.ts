// A reply held for one more look, then a real send tool, then silence: only a send that reached the person of the turn
// takes the place of the held words. The agent is scripted; a stand-in answers each provider.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../microsoft/auth.js', async (orig) => ({ ...(await orig<object>()), getValidAccessTokenForAccount: async () => 'token' }));
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import '../../agent/tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import path from 'node:path';
import { AGENT, db, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { installJudgment } from '../../agent/decision-hooks.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { homeDir } from '../../home.js';
import { resolveOrCreateConversation } from '../../memory/conversations.js';
import { readDeliveriesLaneRows } from '../../memory/deliveries-lane.js';
import { insertEngineEventIfAbsent } from '../../memory/message-store.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { setTwilioCredentials, updateTwilioSettings, upsertTwilioNumber } from '../../twilio/auth.js';
import { insertInboundMessageIfAbsent } from '../ask-title.js';
import { agentAsks, answerAgent, call, count, deliverAll, FIRST, openDesk, OWNER_PHONE, ownerSays, requestState, results, SECOND, turn, writes } from './helpers/contact-desk.js';

const GIVE_UP = 'I could not find the total.', OWNERS_CHAT = '19:owner@thread.v2', ANOTHER_CHAT = '19:another@thread.v2';
const text = (to: string) => call('imessage_send', { recipient: to, message: 'About the total.' });
const sms = (to: string) => call('sms_send', { to, body: 'About the total.' });
const teams = (chat: string) => call('teams_send_message', { chat_id: chat, message: 'About the total.' });
const sent = () => count("deliveries WHERE tool IN ('imessage_send', 'sms_send', 'teams_send_message') AND outcome = 'delivered'");
const shown = () => count(`messages m JOIN deliveries d ON d.message_id = m.id AND d.tool = 'dashboard' WHERE m.content = '${GIVE_UP}'`);
const routed = () => count(`deliveries WHERE tool = 'auto-route' AND json_extract(payload_json, '$.text') = '${GIVE_UP}'`);

beforeEach(() => {
  openDesk();
  const people = JSON.stringify([{ address: OWNER_PHONE, name: 'Owner', is_primary: true }, { address: FIRST, name: 'First' }, { address: SECOND, name: 'Second' }]);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('twilio_sms_approved_senders', ?), ('teams_approved_senders', ?)")
    .run(people, JSON.stringify([{ address: 'owner@example.com', name: 'Owner', is_primary: true }]));
  clearPlatformConfigCache();
  setTwilioCredentials('AC1', 'token');
  updateTwilioSettings({ enabled: true, smsEnabled: true });
  upsertTwilioNumber('+15550100009', { isDefault: true, smsEnabled: true });
  db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, enabled, connected, send_email) VALUES ('agent', 'agent', 1, 'agent@example.com', 1, 1, 1)").run();
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ sid: 'S1', id: 'sent-1' }), { status: 201, headers: { 'content-type': 'application/json' } }));
  installJudgment(async (purpose, a) => purpose !== 'reply_claims' ? null
    : Object.fromEntries(Object.keys(a.questions).map((k) => [k, k === 'gives_up_on_request' && (a.state as { reply: string }).reply === GIVE_UP])));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

/** The owner has written to the agent in his own Teams chat, and that is answered. */
function ownersChat(): void {
  const conversationId = resolveOrCreateConversation(AGENT, { channel: 'teams', provider: 'teams', counterpartyId: 'owner@example.com', threadRoot: OWNERS_CHAT });
  insertInboundMessageIfAbsent({ id: 'hello', agentId: AGENT, role: 'user', content: 'Hello', channel: 'teams', senderId: 'owner@example.com', authorized: true, conversationId,
    inboundMeta: JSON.stringify({ channel: 'teams', sender: 'owner@example.com', chatId: OWNERS_CHAT, chatType: 'dm', accountKind: 'agent', authorized: true, relation: 'owner' }) } as never);
}

it.each([
  ['an iMessage', () => text(SECOND), ''], ['an iMessage', () => text(SECOND), '[no-reply]'],
  ['an SMS', () => sms(SECOND), ''], ['a Teams message', () => teams(ANOTHER_CHAT), ''],
])('%s to somebody else: the person on the dashboard still gets the held words once', async (_what, send, silence) => {
  const id = await ownerSays('What was the total?');
  await turn({ content: GIVE_UP }, send(), { content: silence }, { content: silence });
  expect([sent(), shown(), requestState(id)], results().join(' ')).toEqual([1, 1, 'done']);
});

it.each([
  ['an iMessage', () => text(OWNER_PHONE)], ['an SMS', () => sms(OWNER_PHONE)],
])('%s to the owner, who asked on the dashboard, takes the place of the held words', async (_what, send) => {
  const id = await ownerSays('What was the total?');
  await turn({ content: GIVE_UP }, send(), { content: '' }, { content: '' });
  expect([sent(), shown(), requestState(id)], results().join(' ')).toEqual([1, 0, 'done']);
});

it('a text to another contact leaves the held words', async () => {
  writes('ask', 'What was the total?');
  await turn({ content: GIVE_UP }, text(SECOND), { content: '' }, { content: '' });
  expect([sent(), routed(), requestState('ask')], results().join(' ')).toEqual([1, 1, 'claimed']);
});

/** What the agent is shown of its own messages when the person next writes in this conversation. */
const shownThere = (channel: string, person: string) => readDeliveriesLaneRows({ agentId: AGENT, counterpartyName: person, recipientHints: [person], alreadyVisible: () => false,
  conversationId: db().prepare('SELECT id FROM conversations WHERE channel = ? AND counterparty_id = ?').pluck().get(channel, person) as string }).map((d) => d.sentText);

it('a text to another address of the same contact is on record where they will answer it, and the held words go where they asked', async () => {
  db().prepare("INSERT INTO contacts (id, display_name, phones) VALUES ('c1', 'First', ?)").run(JSON.stringify([FIRST, SECOND]));
  writes('hello', 'Hello from my other number', SECOND);
  await turn({ content: 'Hello.' });
  deliverAll();
  writes('ask', 'What was the total?');
  await turn({ content: GIVE_UP }, text(SECOND), { content: '' }, { content: '' });
  deliverAll();
  expect([shownThere('imessage', SECOND), routed(), requestState('ask')]).toEqual([expect.arrayContaining(['Hello.', 'About the total.']), 1, 'done']);
});

it('a message in the owner\'s own Teams chat is on record in that chat, and the held words go to the dashboard where he asked', async () => {
  ownersChat();
  await turn({ content: 'Hello.' });
  deliverAll();
  const id = await ownerSays('What was the total?');
  await turn({ content: GIVE_UP }, teams(OWNERS_CHAT), { content: '' }, { content: '' });
  expect([shownThere('teams', 'owner@example.com'), shown(), requestState(id)]).toEqual([expect.arrayContaining(['Hello.', 'About the total.']), 1, 'done']);
});

const RESULT = 'Good morning. The dentist is at ten, and the plumber comes at two.';
/** What the message `ask` asked for each morning is due. */
function dailyRunIsDue(): void {
  model.script.length = 0;
  const add = db().prepare(`INSERT INTO work (id, kind, parent_id, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, task_kind, source_message_id, sequence, opened_at, updated_at)
    VALUES (?, ?, ?, '${AGENT}', ?, ?, 'daily', ?, ?, ?, 0, 'My day', ?, ?, ?, 1700000000000, 1700000000000)`);
  add.run('daily', 'task', null, 'agent', 'tracker', 'claimed', 'task', 1, 'task', 'ask', null);
  add.run('run-1', 'occurrence', 'daily', 'schedule', 'schedule', 'open', 'occurrence', 0, null, null, 1);
  insertEngineEventIfAbsent({ agentId: AGENT, id: 'due', content: 'Time for it', originIntent: 'scheduler', work: { taskId: 'daily', runId: 'run-1', rootKind: 'occurrence', rootId: 'run-1' } });
}

it.each([
  ['iMessage', 'imessage', FIRST, 'known_contact', () => text(SECOND)], ['SMS', 'sms', FIRST, 'known_contact', () => sms(SECOND)],
  ['iMessage', 'imessage', OWNER_PHONE, 'owner', () => text(SECOND)],
])('a scheduled run asked for by %s (%s, %s, %s): a text to somebody else does not hold its result back', async (_what, channel, who, relation, send) => {
  insertInboundMessageIfAbsent({ id: 'ask', agentId: AGENT, role: 'user', content: 'Send me my day each morning.', channel, senderId: who, authorized: true,
    inboundMeta: JSON.stringify({ channel, sender: who, recipientAddress: who, smsFrom: who, smsFromNumber: who, smsTo: '+15550100009', chatType: 'dm', accountKind: 'agent', authorized: true, relation }),
    conversationId: resolveOrCreateConversation(AGENT, { channel, provider: null, counterpartyId: who, threadRoot: null } as never) } as never);
  await turn({ content: 'I will.' });
  deliverAll();
  await turn({ content: '[no-reply]' });   // whether the owner should know of a contact's message
  dailyRunIsDue();
  await turn(send(), { content: RESULT }, { content: '[no-reply]' });
  expect([sent(), count(`deliveries WHERE tool = 'auto-route' AND json_extract(payload_json, '$.text') = '${RESULT}'`)], results().join(' ')).toEqual([1, 1]);
});

function mails(from: string, relation: 'owner' | 'known_contact', words: string): void {
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('gmail_approved_senders_agent', ?)").run(JSON.stringify([{ address: from, name: 'Writer' }]));
  db().prepare("INSERT INTO google_accounts (id, kind, position, email, enabled, connected, send_email) VALUES ('agent', 'agent', 1, 'agent@example.com', 1, 1, 1)").run();
  clearPlatformConfigCache();
  insertInboundMessageIfAbsent({ id: 'ask', agentId: AGENT, role: 'user', content: words, channel: 'email', senderId: from, authorized: true,
    inboundMeta: JSON.stringify({ channel: 'email', sender: from, recipientAddress: from, emailMessageId: 'm-1', emailService: 'gmail', emailAccount: 'agent@example.com', emailSubject: 'Total', accountKind: 'agent', authorized: true, relation }),
    conversationId: resolveOrCreateConversation(AGENT, { channel: 'email', provider: 'gmail', counterpartyId: from, threadRoot: 't-1' }) } as never);
}

it('a text to somebody else: the person who wrote by mail still gets the held words', async () => {
  mails('first@example.org', 'known_contact', 'What was the total?');
  await turn({ content: GIVE_UP }, text(SECOND), { content: '' }, { content: '' });
  expect([sent(), routed()], results().join(' ')).toEqual([1, 1]);
});

it('a file texted on a turn another agent started is on record as handed over: that agent is no address', async () => {
  const file = path.join(homeDir(), 'list.txt');
  agentAsks('peer', 'Peer Desk');
  await turn(call('file_write', { path: file, content: 'soup, bread' }), call('imessage_send', { recipient: OWNER_PHONE, message: 'The list.', attachments: [file] }), answerAgent('peer'));
  expect([sent(), count("turn_artifacts WHERE kind = 'link' AND delivered_at IS NOT NULL")], results().join(' ')).toEqual([1, 1]);
});

it('a file texted to the owner on a run he asked for by mail is not offered again in the mail', async () => {
  const file = path.join(homeDir(), 'list.txt');
  mails('owner@example.com', 'owner', 'Send me my day each morning, and text me the list.');
  await turn({ content: 'I will.' });
  deliverAll();
  dailyRunIsDue();
  await turn(call('file_write', { path: file, content: 'soup, bread' }), call('imessage_send', { recipient: OWNER_PHONE, message: 'The list.', attachments: [file] }), { content: RESULT });
  expect(db().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = 'auto-route'").pluck().all(), results().join(' ')).toEqual(['I will.', RESULT]);
});
