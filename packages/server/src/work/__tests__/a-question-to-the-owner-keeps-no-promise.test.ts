// A promise in a reply is kept by work on the board. A question to the owner beside it is not that work.
import { beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === '+15550100001' }));
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import { installJudgment } from '../../agent/decision-hooks.js';
import { db, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { assign, asked, call, deliverAll, openDesk, ownerSays, raise, together, turn, writes, yours } from './helpers/contact-desk.js';

beforeEach(openDesk);

const Q = 'Which total?';
const LATER = { content: 'I asked the owner. I will text you the total tonight.' }, LISTED = { content: 'I have put the follow-up on the list.' };
/** The decision model reads this in every reply, and nothing else. */
const reads = (claim: string) => installJudgment(async (_p, a) => Object.fromEntries(Object.keys(a.questions).map((k) => [k, k === claim])));
const ask = { raise: () => raise(Q), work_open: () => assign(Q), news: () => raise('A receipt came.', { needs_reply: false }) };
const task = () => call('work_open', { kind: 'task', title: 'Text the total', goal: 'The contact knows the total' });
const reminder = () => call('work_open', { kind: 'reminder', what: 'Text the total', when: '2031-03-01T09:00' });

it.each(['raise', 'work_open'] as const)('a later follow-up beside a question by %s is asked about once, and the reply goes out once', async (by) => {
  reads('promises_later_follow_up');
  writes('first', 'What did that cost?');
  await turn(ask[by](), LATER, LATER);
  expect([asked(), model.calls.length]).toEqual([[Q], 3]);
  deliverAll();
  expect(db().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE channel = 'imessage'").pluck().all()).toEqual([LATER.content]);
});

it.each(['raise', 'work_open', 'news'] as const)('a reply that says the follow-up is recorded beside %s is asked about', async (by) => {
  reads('claims_promise_recorded');
  writes('first', 'What did that cost?');
  await turn(ask[by](), LISTED, LISTED);
  expect(model.calls).toHaveLength(3);
});

it('a reply that says the question itself is on the list claims no more than that, and goes out as written', async () => {
  installJudgment(async (_p, a) => Object.fromEntries(Object.keys(a.questions).map((k) => [k, k === 'claims_promise_recorded' || k === 'claims_saved_or_written'])));
  await ownerSays('Put on my list which day the party is.');
  const said = { content: 'Added to your list: Saturday the 9th or Sunday the 10th?' };
  await turn(assign('Which day shall the party be, Saturday the 9th or Sunday the 10th?'), said, said);
  expect(model.calls).toHaveLength(2);
});

it.each([['a task', task, 'promises_later_follow_up', LATER], ['a reminder', reminder, 'promises_later_follow_up', LATER],
  ['a task', task, 'claims_promise_recorded', LISTED], ['a reminder', reminder, 'claims_promise_recorded', LISTED]] as const)
('%s opened beside the question keeps it (%#)', async (_w, kept, claim, reply) => {
  reads(claim);
  writes('first', 'What did that cost?');
  await turn(together(assign(Q), kept()), reply, reply);
  expect(model.calls).toHaveLength(2);
});

it('a promise recorded beside the question outlives the owner\'s answer', async () => {
  writes('first', 'What did that cost?');
  await turn(raise(Q), call('work_open', { kind: 'commitment', description: 'Tell the contact the total.' }), { content: 'I will text you the total.' });
  deliverAll();
  await ownerSays('It was 42.', yours()[0].id);
  await turn({ content: 'Thanks.' });
  expect([db().prepare("SELECT state FROM work WHERE kind = 'commitment'").pluck().get(), asked()]).toEqual(['open', []]);
});
