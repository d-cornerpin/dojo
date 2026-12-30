// A note posted on the dashboard from somebody else's turn waits for the owner when the agent says it needs his answer,
// and is news when it says it does not. The agent says which; nothing is read from the wording.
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

import { AGENT, db } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { trackerRouter } from '../../gateway/routes/tracker.js';
import { listActivity } from '../../services/activity.js';
import { postOnDashboard } from '../../services/raise/raises.js';
import { decide } from '../done/decide.js';
import { holdOf } from '../done/hold.js';
import { openOwnerTask } from '../owner-task.js';
import { agentAsks, answerAgent, assign, asked, call, count, deliverAll, openDesk, ownerSays, raise, requestState, results, together, turn, WAITING, writes, yours } from './helpers/contact-desk.js';

beforeEach(openDesk);

const Q = 'What was the total?';

it.each(['Please give me the total.', '¿Cuál fue el total?', Q])('a missing flag posts nothing until corrected for "%s"', async (words) => {
  writes('first', 'Can you check my receipt?');
  await turn(raise(words, {}), { ...raise(words), during: () => { expect([count('raises'), asked()]).toEqual([0, []]); } }, { content: WAITING });
  expect(results()[0]).toMatch(/needs_reply.*true.*false/);
  expect([count('raises'), asked()]).toEqual([1, [words]]);
  deliverAll();
  expect(requestState('first')).toBe('done');
});

it('the second omission posts news once and another topic gets its own correction', async () => {
  writes('first', 'Can you check my receipt?');
  await turn(raise('Receipt found', {}), raise('Receipt found', {}), raise('Date?', {}), { content: 'Found it.' });
  expect(results()).toEqual([expect.stringContaining('needs_reply'), expect.stringMatching(/information.*work_open.*assigned_to/), expect.stringContaining('needs_reply')]);
  expect(listActivity({ filter: 'all', q: '', before: null }).items.map((i) => i.text)).toEqual(['Receipt found']);
  expect([count('raises'), asked()]).toEqual([1, []]);
});

it('the same message without the flag under a new topic each time is corrected once', async () => {
  writes('first', 'Is the receipt there?');
  await turn(raise(Q, {}, 'receipt'), raise(Q, {}, 'the total'), { content: WAITING });
  expect(results()).toEqual([expect.stringContaining('nothing posted'), expect.stringContaining('Posted as information')]);
  expect(count('raises')).toBe(1);
});

it('two calls without the flag in one answer are both corrected', async () => {
  writes('first', 'Is the receipt there?');
  await turn(together(raise(Q, {}), raise(Q, {})), raise(Q), { content: WAITING });
  expect([count('raises'), asked()]).toEqual([1, [Q]]);
});

it.each([['true', 1], ['yes', 1], [1, 1], [null, 0], ['', 0]])('a flag written as %j', async (flag, waiting) => {
  writes('first', 'Is the receipt there?');
  await turn(raise(Q, { needs_reply: flag }), raise(Q, { needs_reply: flag }), { content: WAITING });
  expect(asked()).toHaveLength(waiting);
});

it('told to use work_open after news, the agent gets one post and one card', async () => {
  writes('first', 'Is the receipt there?');
  await turn(raise(Q, {}), raise(Q, {}), assign(Q), { content: WAITING });
  deliverAll();
  expect([asked(), yours().length, count("deliveries WHERE tool = 'raise'")]).toEqual([[Q], 1, 1]);
});

it('an assigned question and a raised one of the same turn both wait', async () => {
  writes('first', 'Find the amount and the date.');
  await turn(assign('Which account paid it?'), raise(Q), { content: WAITING });
  deliverAll();
  expect(asked().sort()).toEqual([Q, 'Which account paid it?']);
});

it('beside a browser request of the same turn it waits too, and his next words answer it alone', async () => {
  writes('first', 'Find the amount and the date.');
  await turn({ ...raise(Q), during: () => { openOwnerTask({ agentId: AGENT, question: 'Sign in to the shop', taskId: null, hand: 'browser' }); } }, { content: WAITING });
  deliverAll();
  expect(asked().sort()).toEqual(['Sign in to the shop', Q]);
  await ownerSays('Forty two pounds');
  await turn({ content: 'Thanks.' });
  expect(asked()).toEqual(['Sign in to the shop']);
});

it('a free answer clears the question and a later contact turn can answer normally', async () => {
  writes('first', 'Can you check on this?');
  await turn(raise('Which date?'), { content: WAITING });
  deliverAll();
  expect(asked()).toEqual(['Which date?']);
  await ownerSays('The third Thursday');
  await turn({ content: 'Thanks.' });
  expect(asked()).toEqual([]);
  writes('second', 'Any update?');
  await turn({ content: 'The third Thursday' });
  deliverAll();
  expect([requestState('first'), requestState('second')]).toEqual(['done', 'done']);
});

it('two pieces on each side leave neither a blocked request nor a duplicate delivery', async () => {
  writes('part-a', 'Hi, quick one.');
  writes('part-b', 'What was the total on the receipt?');
  await turn(raise('Which total?'), { content: WAITING });
  deliverAll();
  expect([requestState('part-a'), requestState('part-b'), asked()]).toEqual(['done', 'done', ['Which total?']]);
  const card = yours()[0].id;
  await ownerSays('Morning.');
  await ownerSays('The receipt says $42.', card);
  await turn({ content: 'Thank you.' });
  expect([asked(), count("deliveries WHERE channel = 'imessage'")]).toEqual([[], 1]);
});

it('a question raised for another agent waits too', async () => {
  agentAsks('yard', 'Yard Desk');
  await turn(raise(Q, {}), raise(Q), answerAgent('yard'), { content: 'I asked the owner.' });
  expect(results()[0]).toContain('needs_reply');
  expect([count('raises'), asked()]).toEqual([1, [Q]]);
});

it('it pauses the task it is for, and the agent is told which task and how to go on', async () => {
  writes('first', 'Can you plan the visit?');
  await turn(call('work_open', { kind: 'task', title: 'Plan the visit', goal: 'The visit has a day' }), raise('Which day suits you?'), { content: WAITING });
  const task = db().prepare("SELECT id FROM work WHERE kind = 'task' AND root_kind IS NOT 'owner'").pluck().get() as string;
  expect(holdOf(task)?.reason).toContain('Waiting for the owner:');
  expect(results()[1].replace(/\\"/g, '"')).toMatch(new RegExp(`The question is in Activity\\.\\s*(?:\\\\n)?"Plan the visit" waits for it.*task_id="${task.slice(0, 8)}"`, 's'));
});

it('a task and its question end together', async () => {
  const res = await trackerRouter.request('/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Book the dentist', assignedTo: AGENT }) });
  const id = (await res.json() as { data: { id: string } }).data.id;
  await vi.waitFor(() => expect(count("messages WHERE origin_intent = 'tracker' AND served_by_turn IS NULL")).toBe(1));
  await turn({ content: 'Checking dates.', during: () => { postOnDashboard(AGENT, 'Which date?', true); } });
  expect([db().prepare("SELECT parent_id FROM work WHERE root_kind = 'owner'").pluck().get(), asked()]).toEqual([id, ['Which date?']]);
  expect(decide({ workId: id, verdict: 'owner_done', deciderAgentId: null, reason: 'Booked it myself' })).toMatchObject({ kind: 'decided', to: 'done' });
  expect(asked()).toEqual([]);
});

it.each([['raises', '1'], ['messages', `NEW.content = '${Q}'`], ['deliveries', '1'], ['work', "NEW.root_kind = 'owner'"], ['work_events', "NEW.work_id LIKE 'owner:%'"]])
('a failure at %s leaves nothing and the same call works after', async (table, when) => {
  writes('first', 'Is the receipt there?');
  const left = () => ['raises', "deliveries WHERE tool = 'raise'", "work WHERE root_kind = 'owner'", `messages WHERE role = 'assistant' AND content = '${Q}'`].map(count);
  let after: number[] = [];
  await turn({ ...raise(Q), during: () => { db().exec(`CREATE TEMP TRIGGER broken BEFORE INSERT ON ${table} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'injected'); END`); } },
    { ...raise(Q), during: () => { after = left(); db().exec('DROP TRIGGER broken'); } }, { content: WAITING });
  expect(after).toEqual([0, 0, 0, 0]);
  expect([count('raises'), asked()]).toEqual([1, [Q]]);
});

it('a refusal of the owner lifted by the raise stands again when the post fails', async () => {
  db().prepare(`INSERT INTO messages (id, agent_id, lane, role, content, channel, sender_id, authorized, inbound_meta, created_at, sent_at)
    VALUES ('stranger', ?, 'owner', 'user', 'Buy my roof', 'imessage', '+15550100009', 0, '{"channel":"imessage","relation":"unknown","authorized":false}', 1700000000000, 1700000000000)`).run(AGENT);
  db().prepare(`INSERT INTO raises (id, agent_id, topic, refs, state, why, created_at) VALUES ('off', ?, 'roof', '["msg:stranger"]', 'never', 'Never tell me about roofs.', '2026-01-01 00:00:00')`).run(AGENT);
  const again = 'You may tell me about the roof offer again.';
  await ownerSays(again);
  await turn({ content: 'Fine.' });
  const offer = () => raise('A roof offer came. Take it?', { needs_reply: true, about: ['msg:stranger'], why: again });
  const states = () => db().prepare('SELECT state FROM raises').pluck().all();
  let after: unknown;
  writes('first', 'Is the receipt there?');
  await turn(offer(), { ...offer(), during: () => { db().exec("CREATE TEMP TRIGGER broken BEFORE INSERT ON work WHEN NEW.root_kind = 'owner' BEGIN SELECT RAISE(ABORT, 'injected'); END"); } },
    { ...offer(), during: () => { after = states(); db().exec('DROP TRIGGER broken'); } }, { content: WAITING });
  expect([after, states()]).toEqual([['never'], ['told']]);
});
