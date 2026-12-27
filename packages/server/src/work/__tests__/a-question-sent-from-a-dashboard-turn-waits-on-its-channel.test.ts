// The owner chats on the dashboard and the agent sends its question somewhere else, through the real send tool down to
// the network call: the question waits on that channel, and only his answer there, Reply or Done ends it.
import path from 'node:path';
import type { ActivityPage } from '@dojo/shared';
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
import { activityRouter } from '../../gateway/routes/activity.js';
import { submitUserMessage } from '../../gateway/routes/chat.js';
import { homeDir } from '../../home.js';
import { resolveOrCreateConversation } from '../../memory/conversations.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { listActivity } from '../../services/activity.js';
import { setTwilioCredentials, updateTwilioSettings, upsertTwilioNumber } from '../../twilio/auth.js';
import { AGENT, db, freshDesk, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { insertInboundMessageIfAbsent } from '../ask-title.js';

const ASK = 'Does Tuesday at 10 suit you?';
const NUMBER = '+12025550199', MAIL = 'owner@example.com', CHAT = '19:his-chat';
let calls = 0;

/** Each channel: the agent's call, and where a message of his there is filed by its own watcher. */
const WAYS = {
  imessage: { send: ['imessage_send', { recipient: NUMBER, message: ASK }], his: { provider: 'imessage', counterpartyId: NUMBER, threadRoot: null } },
  sms: { send: ['sms_send', { to: NUMBER, body: ASK }], his: { provider: 'twilio', counterpartyId: NUMBER, threadRoot: null } },
  teams: { send: ['teams_send_message', { chat_id: CHAT, message: ASK }], his: { provider: 'teams', counterpartyId: MAIL, threadRoot: CHAT } },
  email: { send: ['gmail_send', { to: MAIL, subject: 'Dentist', body: ASK }], his: { provider: 'gmail', counterpartyId: MAIL, threadRoot: 't-1' } },
} as const;
type Way = keyof typeof WAYS;

const writes = (way: Way, words: string) => insertInboundMessageIfAbsent({
  id: `in-${++calls}`, agentId: AGENT, role: 'user', content: words, channel: way, senderId: WAYS[way].his.counterpartyId, authorized: true,
  inboundMeta: JSON.stringify({ channel: way, accountKind: 'agent', authorized: true, relation: 'owner', chatId: CHAT, chatType: 'dm', ownerWords: words, ownerWordsAt: Date.now() }),
  conversationId: resolveOrCreateConversation(AGENT, { channel: way, ...WAYS[way].his }),
} as never);
const says = async (words: string) => expect((await submitUserMessage(AGENT, words)).ok).toBe(true);
const asked = () => listActivity({ filter: 'yours', q: '', before: null }).items.map((i) => [...i.asks!.questions, i.asks!.channel]);
/** What the page is given for one of its lists: the words of each row and how he dealt with it. */
const page = async (filter: string) => {
  const { data } = await (await activityRouter.request(`/?filter=${filter}`)).json() as { data: ActivityPage };
  return { rows: data.items.map((i) => [i.text, i.seen, i.repliedAt !== null, i.doneAt !== undefined]), open: data.open };
};
const later = () => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2000 });

beforeEach(() => {
  freshDesk(runMigrations);
  clearPlatformConfigCache();
  setTwilioCredentials('AC1', 'token');
  updateTwilioSettings({ enabled: true, smsEnabled: true });
  upsertTwilioNumber('+12025550119', { isDefault: true, smsEnabled: true });
  const him = (address: string) => JSON.stringify([{ address, name: 'Householder', is_primary: true }]);
  const set = db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
  set.run('imessage_approved_senders', him(NUMBER));
  set.run('teams_approved_senders', him(MAIL));
  for (const [id, kind, email] of [['agent', 'agent', 'agent@example.com'], ['user', 'user', MAIL]]) for (const table of ['google_accounts', 'microsoft_accounts'])
    db().prepare(`INSERT INTO ${table} (id, kind, position, email, enabled, connected, send_email) VALUES (?, ?, 1, ?, 1, 1, 1)`).run(id, kind, email);
  // The chat he writes in on Teams is known from an old message of his.
  db().prepare("INSERT INTO messages (id, agent_id, role, content, channel, sender_id, inbound_meta, served_by_turn) VALUES ('old', ?, 'user', 'Hello', 'teams', ?, ?, 0)")
    .run(AGENT, MAIL, JSON.stringify({ channel: 'teams', chatId: CHAT, chatType: 'dm' }));
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ sid: 'S1', id: 'sent-1', threadId: 't-1' }), { status: 201, headers: { 'content-type': 'application/json' } }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function asksBy(way: Way, title = ASK, closing = `I asked you there: ${ASK}`) {
  await says('Ask me somewhere else');
  const [name, args] = WAYS[way].send;
  model.script.push(
    { toolCalls: [{ id: `c${++calls}`, name: 'work_open', arguments: { kind: 'task', assigned_to: 'user', title } }] },
    { toolCalls: [{ id: `c${++calls}`, name, arguments: { ...args } }] }, { content: closing });
  await runV2Turn(AGENT);
  expect(db().prepare('SELECT outcome FROM deliveries WHERE tool = ?').pluck().get(name), 'it went out').toBe('delivered');
  later();
}

it.each(Object.keys(WAYS) as Way[])('a question sent by %s waits there until he answers there', async (way) => {
  await asksBy(way);
  expect(asked()).toEqual([[ASK, way]]);
  expect(listActivity({ filter: 'yours', q: '', before: null }).items.map((i) => i.text), 'the row is the question, without a subject').toEqual([ASK]);
  await says('What is two plus two?');
  expect(asked(), 'words in the chat leave it').toEqual([[ASK, way]]);
  later();
  writes(way, 'Yes, that suits');
  expect(asked()).toEqual([]);
});

it.each(Object.keys(WAYS) as Way[])('a question sent by %s in other words than its title waits there too', async (way) => {
  const title = 'Is Tuesday at 10 a good time for the dentist?';
  await asksBy(way, title, 'I have asked you about the dentist.');
  expect(listActivity({ filter: 'yours', q: '', before: null }).items.map((i) => i.text)).toEqual([expect.stringContaining(ASK)]);
  await says('What is two plus two?');
  expect(asked(), 'words in the chat leave it').toEqual([[title, way]]);
  later();
  writes(way, 'Yes, that suits');
  expect(asked()).toEqual([]);
});

it.each(Object.keys(WAYS) as Way[])('a question sent by %s and answered there stands under All as replied, and is not new', async (way) => {
  await asksBy(way);
  expect(await page('open')).toMatchObject({ rows: [[ASK, false, false, false], expect.anything()], open: 2 });
  writes(way, 'Yes, that suits');
  model.script.push({ content: '' });
  await runV2Turn(AGENT);
  expect(db().prepare("SELECT state FROM work WHERE root_kind = 'owner'").pluck().all(), 'it has ended').toEqual(['abandoned']);
  expect((await page('all')).rows).toContainEqual([ASK, true, true, false]);
  expect((await page('open')).rows.map(([text]) => text)).not.toContain(ASK);
});

it('Done ends a question that was sent by text: it stands under All as done, whatever he writes there later', async () => {
  await asksBy('sms');
  const [item] = listActivity({ filter: 'yours', q: '', before: null }).items;
  expect((await activityRouter.request(`/${item.id}/done`, { method: 'POST' })).status).toBe(200);
  expect(asked()).toEqual([]);
  vi.setSystemTime(Date.now() + 2000);
  writes('sms', 'What is two plus two?');
  expect((await page('all')).rows).toContainEqual([ASK, true, false, true]);
  expect((await page('open')).rows.map(([text]) => text)).not.toContain(ASK);
});

it('a question asked and answered in the chat before him stands under All as replied too', async () => {
  await says('Plan the dentist');
  model.script.push({ toolCalls: [{ id: `c${++calls}`, name: 'work_open', arguments: { kind: 'task', assigned_to: 'user', title: ASK } }] }, { content: ASK });
  await runV2Turn(AGENT);
  await activityRouter.request('/seen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ onScreen: [listActivity({ filter: 'yours', q: '', before: null }).items[0].id], live: true }) });
  later();
  await says('Yes, it does');
  expect((await page('all')).rows).toEqual([[ASK, true, true, false]]);
  expect((await page('open')).rows).toEqual([]);
});

it('a text that asked him nothing is not in Activity', async () => {
  await says('Text me the address');
  model.script.push({ toolCalls: [{ id: `c${++calls}`, name: 'sms_send', arguments: { to: NUMBER, body: 'Mill Lane 4' } }] }, { content: 'Sent.' });
  await runV2Turn(AGENT);
  expect((await page('all')).rows.map(([text]) => text)).not.toContain('Mill Lane 4');
});
