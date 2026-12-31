// Whether his words answer a question is judged after the reply is out, in a few requests, and never ahead of a person who waits.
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

import { openAgentCall } from '../../agent/abortable-call.js';
import { installJudgment } from '../../agent/decision-hooks.js';
import { noteArrivalWhileBusy } from '../../agent/shared-state.js';
import { AGENT, db } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { asked, assign, deliverAll, openDesk, OWNER_PHONE, ownerSays, raise, turn, WAITING, writes } from './helpers/contact-desk.js';

const DATE = 'Which date?', GATE = 'Which gate?';
const NO = { reacts: false };
/** The messages judged so far, and what the judge does with the next one. */
const judged: string[] = [];
let judge: () => Promise<Record<string, boolean> | null>;
beforeEach(async () => {
  openDesk();
  judged.length = 0;
  judge = async () => NO;
  installJudgment(async (name, ask) => {
    if (!name.startsWith('owner_words/answers')) return null;
    judged.push((ask.state as { conversation: string[] }).conversation.at(-1)!.replace('Person: ', ''));
    return judge();
  });
  writes('first', 'Can you book the visit?');
  await turn(raise(DATE), { content: WAITING });
  deliverAll();
});
/** A second question, which went to him by iMessage. */
const ownerAsksByPhone = async (): Promise<void> => {
  writes('plan', 'Plan my visit.', OWNER_PHONE);
  await turn(assign(GATE), { content: GATE });
  deliverAll();
  await new Promise((r) => setTimeout(r, 5));
};
/** Six messages of his that turns have read and nothing has judged. */
const sixUnjudged = async (): Promise<void> => {
  judge = async () => null;
  for (const n of [1, 2, 3, 4, 5, 6]) { await ownerSays(`Remark ${n}`); await turn({ content: 'Noted.' }); }
  judged.length = 0;
};

it('the reply is out before his words are judged', async () => {
  let sent: unknown;
  judge = async () => { sent = db().prepare("SELECT COUNT(*) FROM messages m JOIN turns t ON t.answer_message_id = m.id WHERE m.content = 'Sunny.'").pluck().get(); return NO; };
  await ownerSays('What is the weather?');
  await turn({ content: 'Sunny.' });
  expect([judged.length, sent]).toEqual([1, 1]);
});

it('the first request that gets no answer is the last of that turn\'s end', async () => {
  await sixUnjudged();
  await turn({ content: 'Still here.' });
  expect(judged).toEqual(['Remark 6']);
});

it('one turn\'s end asks at most five, however many questions wait', async () => {
  await sixUnjudged();
  await ownerAsksByPhone();
  for (const n of [1, 2]) { writes(`note-${n}`, `Note ${n}`, OWNER_PHONE); await turn({ content: 'Noted.' }); }
  judged.length = 0;
  judge = async () => NO;
  await turn({ content: 'Still here.' });
  expect(judged).toHaveLength(5);
  expect(asked().sort()).toEqual([DATE, GATE]);
});

it('nothing is judged while another person waits, and it is taken up later', async () => {
  await ownerSays('Friday');
  judge = async () => ({ reacts: true });
  await turn({ content: 'Noted.', during: () => writes('second', 'Any news?') });
  expect([judged, asked()]).toEqual([[], [DATE]]);
  await turn({ content: 'It is Friday.' });
  expect([judged, asked()]).toEqual([['Friday'], []]);
});

it('a person who writes while it judges cuts the request', async () => {
  judge = () => new Promise((resolve) => {
    const slot = openAgentCall(AGENT, 'turn');   // as the decision call opens it
    slot.signal.addEventListener('abort', () => { slot.release(); resolve(null); });
    writes('second', 'Any news?');
    noteArrivalWhileBusy(AGENT);
  });
  await ownerSays('What is the weather?');
  await turn({ content: 'Sunny.' });
  expect([judged.length, asked()]).toEqual([1, [DATE]]);
});

it('his answer by iMessage is judged while the receipt of the reply is still to come', async () => {
  await ownerAsksByPhone();
  judge = async () => ({ reacts: true });
  writes('gate', 'The east one', OWNER_PHONE);
  await turn({ content: 'Noted.' });
  expect([judged, asked()]).toEqual([['The east one'], [DATE]]);
});
