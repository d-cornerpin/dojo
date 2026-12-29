// What the agent tells the owner while it answers somebody else stands in Activity, each note with the files of its own turn.
import { beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
const PHONE = vi.hoisted(() => '+15550100001');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === PHONE }));
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import { runV2Turn } from '../../agent/v2/loop.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runMigrations } from '../../db/migrations.js';
import { queueCanvasDoc } from '../../agent/pending-attachments.js';
import { resolvePendingDelivery } from '../../agent/v2/deliveries.js';
import { resolveOrCreateConversation } from '../../memory/conversations.js';
import { activitySummary, listActivity, markOpened } from '../../services/activity.js';
import { AGENT, db, freshDesk, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { insertInboundMessageIfAbsent } from '../ask-title.js';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';

let calls = 0, dir = '';
beforeEach(() => { freshDesk(runMigrations); db().pragma('foreign_keys = ON'); clearPlatformConfigCache(); dir = fs.mkdtempSync(path.join(homeDir(), 'i2-')); });
const FIRST = '+15550100002', SECOND = '+15550100003';
const call = (name: string, args: Record<string, unknown>) => ({ toolCalls: [{ id: `c${++calls}`, name, arguments: args }] });
const turn = async (...steps: typeof model.script) => { model.script.push(...steps); await runV2Turn(AGENT); };
const raise = (message: string, topic = message) => call('raise', { topic, why: 'Requested by contact', decision: 'tell', channel: 'dashboard', message, needs_reply: false });
const all = (filter: 'all' | 'open' | 'files' = 'all', q = '') => listActivity({ filter, q, before: null });
const shown = () => all().items.map((i) => [i.text, i.files.map((f) => f.name)]);
const payloads = () => db().prepare("SELECT payload_json FROM deliveries WHERE tool = 'auto-route'").pluck().all().map((p) => JSON.parse(String(p)));
const deliver = () => { for (const id of db().prepare("SELECT id FROM deliveries WHERE tool = 'auto-route' AND outcome = 'pending'").pluck().all() as string[]) resolvePendingDelivery(id, { outcome: 'delivered' }); };
function doc(name: string, words = name) {
  const p = path.join(dir, name); fs.writeFileSync(p, words);
  queueCanvasDoc(AGENT, { fileId: `f-${name}`, filename: name, mimeType: 'application/pdf', category: 'pdf', size: words.length, path: p, openInCanvas: true });
  return p;
}
function inbound(id: string, from: string, more: Record<string, unknown> = {}, threadRoot: string | null = null) {
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: PHONE, name: 'Sam', is_primary: true }, { address: FIRST, name: 'Patron' }, { address: SECOND, name: 'Second' }]));
  clearPlatformConfigCache();
  insertInboundMessageIfAbsent({ id, agentId: AGENT, role: 'user', content: 'Where is the receipt?', channel: 'imessage', senderId: from, authorized: true,
    inboundMeta: JSON.stringify({ channel: 'imessage', sender: from, recipientAddress: from, chatType: 'dm', accountKind: 'agent', authorized: true, relation: from === PHONE ? 'owner' : 'known_contact', ...more }),
    conversationId: resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: null, counterpartyId: threadRoot ? null : from, threadRoot }) } as never);
}

it('two contacts, the same words: two notes, each with the file of its own turn, no reply to a contact among them', async () => {
  inbound('a', FIRST);
  await turn({ ...raise('Which receipt?', 'first'), during: () => { doc('one.pdf'); } }, { content: 'Checking, first.' });
  inbound('b', SECOND);
  await turn({ ...raise('Which receipt?', 'second'), during: () => { doc('two.pdf'); } }, { content: 'Checking, second.' });
  deliver();
  expect(shown()).toEqual([['Which receipt?', ['two.pdf']], ['Which receipt?', ['one.pdf']]]);
});

it.each([['a contact', FIRST], ['the owner', PHONE]])('a group chat, written by %s', async (_w, from) => {
  inbound('g', from, { chatType: 'group', threadId: 'chat-9', recipientAddress: 'chat-9' }, 'chat-9');
  await turn({ ...raise('A note for you'), during: () => { doc('plan.pdf'); } }, { content: 'Words for the group.' });
  deliver();
  expect(JSON.stringify(payloads())).not.toContain('A note for you');
  expect(shown().map((s) => s[0])).not.toContain('Words for the group.');
  if (from === FIRST) expect(shown()).toEqual([['A note for you', ['plan.pdf']]]);
});

it('another agent as requester: the note stands with its file, the words to that agent do not', async () => {
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('yard', 'Yard Desk', 'm', 'idle', '{}', 'ronin')").run();
  insertInboundMessageIfAbsent({ id: 'a2a-1', agentId: AGENT, role: 'user', lane: 'a2a', content: '[A2A:QUESTION thread:thread-0001 from:Yard Desk] what was the total?',
    sourceAgentId: 'yard', a2aThreadId: 'thread-0001', a2aIntent: 'QUESTION', a2aRequiresResponse: true } as never);
  await turn({ ...raise('Yard Desk asks for the total'), during: () => { doc('total.pdf'); } },
    call('send_to_agent', { agent: 'yard', message: 'Looking.', intent: 'ANSWER', thread_id: 'thread-0001' }), { content: 'I told Yard Desk.' });
  expect(shown()).toEqual([['Yard Desk asks for the total', ['total.pdf']]]);
});

it('a note without files has none, also when the turn before had some; a deleted file is said to be gone', async () => {
  let gone = '';
  inbound('a', FIRST);
  await turn({ ...raise('With a file'), during: () => { gone = doc('one.pdf'); } }, { content: 'One moment.' });
  inbound('b', FIRST);
  await turn(raise('No file here', 'quite another thing'), raise('No file here', 'quite another thing'), { content: 'Two moments.' });
  fs.rmSync(gone);
  const items = all().items;
  expect(items.find((i) => i.text === 'No file here')!.files).toEqual([]);
  expect(items.find((i) => i.text === 'With a file')!.files.map((f) => [f.name, f.missing])).toEqual([['one.pdf', true]]);
  expect(all('files').items.map((i) => i.text)).toEqual(['With a file']);
  expect(all('all', 'one.pdf').items.map((i) => i.text)).toEqual(['With a file']);
});

it('is new until opened, is in the welcome, and then leaves Open; an old one that was marked at the upgrade is not new', async () => {
  inbound('a', FIRST);
  await turn(raise('A note'), { content: 'One moment.' });
  deliver();
  const [note] = all('open').items;
  expect([note.text, note.seen, activitySummary().unread, activitySummary().welcome.map((w) => w.text)]).toEqual(['A note', false, 1, ['A note']]);
  markOpened([note.id]);
  expect([all('open').items, activitySummary().unread, all().items.length]).toEqual([[], 0, 1]);
  db().prepare("UPDATE messages SET created_at = created_at - 90 * 86400000, seen_at = created_at - 90 * 86400000 WHERE id = ?").run(note.id);
  expect([all().items.map((i) => i.text), activitySummary().unread]).toEqual([['A note'], 0]);
});

it('a note that is also a task of the owner stands once, with its file and its question', async () => {
  inbound('a', FIRST);
  const note = 'Which receipt is this?';
  await turn(call('work_open', { kind: 'task', assigned_to: 'user', title: note }),
    { ...raise(note), during: () => { doc('receipt.pdf'); } }, { content: 'Checking the receipt.' });
  deliver();
  expect(shown()).toEqual([[note, ['receipt.pdf']]]);
  expect(all().items[0].asks?.questions).toEqual([note]);
});

it('a question raised with needs_reply stands in Activity before the turn ends', async () => {
  inbound('a', FIRST);
  let seen: Array<string[] | undefined> = [];
  await turn(call('raise', { topic: 'Saturday', why: 'Requested by contact', decision: 'tell', channel: 'dashboard', message: 'May they come?', needs_reply: true }),
    { content: 'I asked.', during: () => { seen = all().items.map((i) => i.asks?.questions); } });
  expect(seen).toEqual([['May they come?']]);
});
