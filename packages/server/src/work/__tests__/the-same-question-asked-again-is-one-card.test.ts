// The same question asked again takes the place of the first. Two stay apart only for two tasks or for two people.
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
import { openOwnerTask } from '../owner-task.js';
import { agentAsks, answerAgent, askHelper, assign, asked, count, deliverAll, helperAnswers, openDesk, OWNER_PHONE, ownerSays, raise, requestState, SECOND, turn, WAITING, writes, yours } from './helpers/contact-desk.js';

beforeEach(openDesk);

const Q = 'Which day suits you?';
const openQuestions = () => count("work WHERE root_kind = 'owner' AND state = 'open'");
const signIn = () => { openOwnerTask({ agentId: AGENT, question: 'Please sign in.', taskId: null, hand: 'browser' }); };

it.each([['work_open', 'at once'], ['raise', 'at once'], ['work_open', 'late']])('a contact writes again and the agent asks the same again by %s, receipts %s: one card', async (by, receipts) => {
  const ask = (topic: string) => by === 'raise' ? raise(Q, undefined, topic) : assign(Q);
  writes('one', 'Which day is the visit?');
  await turn(ask('the visit'), { content: WAITING });
  if (receipts === 'at once') deliverAll();
  writes('two', 'Any news?');
  await turn(ask('day of the visit'), { content: 'Still waiting, I asked again.' });
  deliverAll();
  expect([asked(), openQuestions()]).toEqual([[Q], 1]);
});

it('asked on the dashboard and again on a text of the owner: one question', async () => {
  await ownerSays('Pay the invoice');
  await turn(assign('Which bank do I use?'), { content: 'Which bank do I use?' });
  writes('own', 'And now?', OWNER_PHONE);
  await turn(assign('Which bank do I use?'), { content: 'Which bank do I use?' });
  expect(openQuestions()).toBe(1);
});

it.each(['the owner', 'a contact'])('asked for %s and again when the helper asked for them has answered: one card', async (who) => {
  if (who === 'the owner') await ownerSays('Plan the visit'); else writes('one', 'Which day is the visit?');
  await turn(assign(Q), askHelper(), { content: WAITING });
  helperAnswers();
  if (who === 'a contact') await turn({ content: '[no-reply]' });   // does the owner need to know?
  await turn(assign(Q), { content: 'Two days are free.' });
  expect(db().prepare('SELECT root_kind FROM turns ORDER BY turn_number DESC').pluck().get()).toBe('a2a');
  expect([asked(), openQuestions()]).toEqual([[Q], 1]);
});

it('asked for a contact and again when the engine asks whether the owner should know: one card', async () => {
  writes('one', 'Which day is the visit?');
  await turn(assign(Q), { content: WAITING });
  await turn(assign(Q), { content: Q });
  expect(db().prepare('SELECT root_kind FROM turns ORDER BY turn_number').pluck().all()).toEqual(['ask', 'engine']);
  expect([asked(), openQuestions()]).toEqual([[Q], 1]);
});

it('two contacts keep two cards, also when one of them is asked for again', async () => {
  writes('a', 'Which day is the visit?');
  await turn(raise(Q, undefined, 'visit day for the first contact'), { content: WAITING });
  writes('b', 'Which day is the visit?', SECOND);
  await turn(raise(Q, undefined, 'day of the second visit'), raise(Q, undefined, 'day of the second visit'), { content: WAITING });
  expect([asked(), new Set(yours().map((i) => i.id)).size]).toEqual([[Q, Q], 2]);
  deliverAll();
  expect([requestState('a'), requestState('b')]).toEqual(['done', 'done']);
  writes('a2', 'And?');
  await turn(assign(Q), { content: 'Asked again.' });
  expect(asked()).toEqual([Q, Q]);
});

it('two other agents keep two cards', async () => {
  for (const [id, name] of [['yard', 'Yard Desk'], ['shed', 'Shed Desk']]) {
    agentAsks(id, name);
    await turn(raise(Q, undefined, `day for ${id}`), answerAgent(id), { content: 'I asked the owner.' });
  }
  expect(asked()).toEqual([Q, Q]);
});

it('a waiting browser request stands once for the contact it serves, and beside the same words for another', async () => {
  writes('a', 'Can you open the account page?');
  await turn({ content: 'Checking.', during: signIn });
  deliverAll();
  writes('a2', 'Any news?');
  await turn(assign('Please sign in.'), { content: 'Still waiting.' });
  deliverAll();
  expect([asked(), yours().map((i) => !!i.browser)]).toEqual([['Please sign in.'], [true]]);
  writes('b', 'Can you finish the other order?', SECOND);
  await turn(raise('Please sign in.'), { content: WAITING });
  expect([asked(), yours().filter((i) => i.browser).length]).toEqual([['Please sign in.', 'Please sign in.'], 1]);
});

it.each(['before', 'after'])('a browser hand-over %s a raise with the same words in one turn: one card, the browser one', async (when) => {
  writes('a', 'Can you open the account page?');
  await turn({ ...raise('Please sign in.'), during: when === 'before' ? signIn : undefined }, { content: WAITING, during: when === 'after' ? signIn : undefined });
  expect([asked(), yours().map((i) => !!i.browser)]).toEqual([['Please sign in.'], [true]]);
});
