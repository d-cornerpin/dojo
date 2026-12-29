// "I'll get back to you" is kept by opened or named work only when that work brings the agent back.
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
import { askHelper, assign, call, openDesk, together, turn, writes } from './helpers/contact-desk.js';

const setSwitch = (to: 'on' | 'off') => db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', ?)").run(to);
beforeEach(() => {
  openDesk();
  setSwitch('on');
  installJudgment(async (_p, a) => Object.fromEntries(Object.keys(a.questions).map((k) => [k, k === 'promises_later_follow_up'])));
});

const REPLY = { content: 'I will come back to you about the invoice.' };
const AT = '2031-03-01T09:00';
const promise = (more = {}) => call('work_open', { kind: 'commitment', description: 'Tell them the invoice total', ...more });
const reminder = (more = {}) => call('work_open', { kind: 'reminder', what: 'Tell them the invoice total', ...more });
const task = () => call('work_open', { kind: 'task', title: 'Find the invoice', goal: 'The total is known' });
const steers = () => db().prepare("SELECT COUNT(*) FROM messages WHERE content LIKE '%promised to follow up later%'").pluck().get();

it.each([
  ['a promise with a time', () => promise({ when: AT }), 0],
  ['a promise with a time, the switch for acting on its own off', () => { setSwitch('off'); return promise({ when: AT }); }, 1],
  ['a question handed to a helper, whose answer wakes the agent', askHelper, 0],
  ['a promise beside a question to the owner', () => together(assign('Which total?'), promise()), 0],
  ['a reminder with a time', () => reminder({ when: AT }), 0],
  ['a task, which the stall steps return to', task, 0],
  ['a promise with no time', () => promise(), 1],
  ['a reminder that was refused for want of a time', () => reminder(), 1],
])('%s opened in the turn (%#)', async (_w, opened, expected) => {
  writes('first', 'What did that cost?');
  await turn(opened(), REPLY, REPLY);
  expect([steers(), model.calls.length]).toEqual([expected, 2 + expected]);
});

it.each([
  ['a task', task, '', 0],
  ['a task paused with no end', task, "UPDATE work SET hold_kind = 'paused', hold_reason = 'waiting' WHERE title = 'Find the invoice'", 1],
  ['a promise with no time', () => promise(), '', 1],
])('%s from an earlier turn that the reply names (%#)', async (_w, opened, then, expected) => {
  writes('first', 'What did that cost?');
  await turn(opened(), { content: 'Noted.' });
  if (then) db().exec(then);
  const before = steers() as number;
  writes('second', 'Any news?');
  await turn(REPLY, REPLY);
  expect((steers() as number) - before).toBe(expected);
});

it('a task opened and ended in the same turn brings nobody back', async () => {
  writes('first', 'What did that cost?');
  await turn(task(), { ...REPLY, during: () => db().exec("UPDATE work SET state = 'abandoned', closed_at = 1 WHERE title = 'Find the invoice'") }, REPLY);
  expect(steers()).toBe(1);
});
