// A question to the owner ends on his answer: a reply to it, or words judged to answer it. Any other message leaves it waiting.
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
vi.mock('../../agent/decision-policy.js', async (orig) => ({ ...(await orig<object>()), onTheModel: () => true }));

import { installJudgment, type Ask } from '../../agent/decision-hooks.js';
import { listActivity } from '../../services/activity.js';
import { doneByOwner } from '../owner-task.js';
import { asked, assign, deliverAll, openDesk, OWNER_PHONE, ownerSays, raise, turn, WAITING, writes, yours } from './helpers/contact-desk.js';

const DATE = 'Which date?', PLACE = 'Which entrance?';
const seen: Ask[] = [];
const stateOf = (ask: Ask) => ask.state as { conversation: string[]; question: string };
/** The scripted judge: which of the questions his words answer; null is a call that failed. */
let answers: string[] | null;
const say = async (words: string, answering: string[] | null, replyTo?: string): Promise<void> => {
  answers = answering;
  await ownerSays(words, replyTo);
  await turn({ content: 'Noted.' });
};
beforeEach(async () => {
  openDesk();
  seen.length = 0;
  installJudgment(async (name, ask) => {
    if (!name.startsWith('owner_words/answers')) return null;
    seen.push(ask);
    return answers && { reacts: answers.includes(stateOf(ask).question) };
  });
  writes('first', 'Can you book the visit?');
  await turn(raise(DATE), raise(PLACE), { content: WAITING });
  deliverAll();
});

it('an unrelated message leaves both waiting, and is judged once', async () => {
  await say('What is the weather?', []);
  expect(asked().sort()).toEqual([DATE, PLACE]);
  await say('And tomorrow?', []);
  expect(seen.map((a) => [stateOf(a).question, stateOf(a).conversation.at(-1)])).toEqual(
    ['What is the weather?', 'And tomorrow?'].flatMap((words) => [PLACE, DATE].map((q) => [q, `Person: ${words}`])));
});

it('words that answer one question end that one alone, and words that answer both end both', async () => {
  await say('Friday', [DATE]);
  expect(asked()).toEqual([PLACE]);
  await say('The east one', [PLACE]);
  expect(asked()).toEqual([]);
});

it('a reply to one card ends that one with no model call, and says nothing about the other', async () => {
  const card = yours().find((i) => i.asks!.questions.includes(DATE))!.id;
  await say('Friday', [DATE, PLACE], card);
  expect([asked(), seen.length]).toEqual([[PLACE], 0]);
});

it('a failed judgment leaves it waiting and the message is judged at the next turn\'s end', async () => {
  await say('Friday, the east one', null);
  expect(asked().sort()).toEqual([DATE, PLACE]);
  answers = [DATE, PLACE];
  writes('second', 'Any news?');
  await turn({ content: 'Friday, by the east entrance.' });
  expect(asked()).toEqual([]);
});

it('Done ends it whatever he wrote before', async () => {
  await say('What is the weather?', null);
  const card = yours().find((i) => i.asks!.questions.includes(DATE))!.id;
  expect(await doneByOwner(card)).toBe(true);
  expect(asked()).toEqual([PLACE]);
});

it('a "yes" to what the agent asked since is judged beside those words', async () => {
  await say('Write the report.', []);
  answers = [];
  await ownerSays('And then?');
  await turn({ content: 'It is ready. Shall I print it?' });
  seen.length = 0;
  await say('Yes', []);
  expect(stateOf(seen[0]).conversation).toEqual([`Assistant (earlier): ${PLACE}`, 'Assistant (just now): It is ready. Shall I print it?', 'Person: Yes']);
});

it('Done on a question he wrote past, never judged, says Done and not that he replied', async () => {
  answers = null;
  writes('plan', 'Plan my visit.', OWNER_PHONE);
  await turn(assign('Which gate?'), { content: 'Which gate?' });
  deliverAll();
  const card = yours().find((i) => i.asks!.questions.includes('Which gate?'))!.id;
  await new Promise((r) => setTimeout(r, 5));
  writes('other', 'What is the weather?', OWNER_PHONE);
  await turn({ content: 'Sunny.' });
  expect(await doneByOwner(card)).toBe(true);
  const row = listActivity({ filter: 'all', q: '', before: null }).items.find((i) => i.id === card)!;
  expect([row.repliedAt, typeof row.doneAt]).toEqual([null, 'number']);
});
