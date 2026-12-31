// A promise made while a question waits for the owner comes back to the agent once he has dealt with the question.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
const J = vi.hoisted(() => ({ judges: false }));
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === '+15550100001' }));
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());
vi.mock('../../agent/decision-policy.js', async (orig) => ({ ...(await orig<object>()), onTheModel: () => J.judges }));

import '../../agent/tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import path from 'node:path';
import { AGENT, db, reopenDesk } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { insertEngineEventIfAbsent } from '../../memory/message-store.js';
import { homeDir } from '../../home.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { nextOwed } from '../../agent/v2/owed.js';
import { abortInFlight, stopFencedRuns } from '../../agent/shared-state.js';
import { renderDojoRules } from '../../prompt/assembler.js';
import { doneByOwner } from '../owner-task.js';
import { forgetHandedCredentialValues, noteHandedCredentialValues } from '../../credentials/secret-values.js';
import { installJudgment } from '../../agent/decision-hooks.js';
import { assign, callOff } from '../call-off.js';
import { assign, call, count, deliverAll, FIRST, openDesk, ownerSays, raise, SECOND, turn, WAITING, writes, yours } from './helpers/contact-desk.js';

const AGENT_TURNS = () => db().prepare('SELECT MAX(turn_number) FROM turns').pluck().get() as number;
const promise = () => db().prepare("SELECT id, state FROM work WHERE kind = 'commitment'").get() as { id: string; state: string };
const toFirst = (message: string) => call('imessage_send', { recipient: FIRST, message });
const told = () => db().prepare("SELECT content FROM messages WHERE origin_intent = 'tracker' ORDER BY seq").pluck().all() as string[];
beforeEach(async () => {
  openDesk();
  J.judges = false;
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
  writes('first', 'Is the shed mine?');
  await turn(raise('Which shed is theirs?'), call('work_open', { kind: 'commitment', description: 'Tell the neighbour which shed is theirs' }), { content: WAITING });
  deliverAll();
});
afterEach(() => { vi.unstubAllEnvs(); });

it('Done wakes the agent once for the promise', async () => {
  await doneByOwner(yours()[0].id);
  expect(told()).toEqual([expect.stringMatching(/pressed Done.*"Which shed is theirs\?".*Your promise is still open.*Tell the neighbour which shed is theirs.*If you have not kept it yet.*never guess it.*\[cmt:/)]);
});

it('an answer the agent did not pass on wakes it too', async () => {
  await ownerSays('The green one.');
  await turn({ content: 'Thanks.' });
  expect(told()).toEqual([expect.stringMatching(/answered what you asked.*Your promise is still open/)]);
});

it('the wake shows what he answered, so it need not be looked up or asked again', async () => {
  await ownerSays('The green one.');
  await turn({ content: 'Thanks.' });
  expect(told()).toEqual([expect.stringContaining(`answered what you asked: "Which shed is theirs?" (the owner's answer: "The green one.")`)]);
});

it('a long answer is cut in the wake and the cut shows; a login the agent handled is blanked', async () => {
  noteHandedCredentialValues(AGENT, ['shed-code-4711']);
  await ownerSays(`The green one, code shed-code-4711. ${'x'.repeat(5000)}`);
  await turn({ content: 'Thanks.' });
  forgetHandedCredentialValues();
  expect(told()).toEqual([expect.stringMatching(/The green one, code <redacted-credential>\. x+…"\)\. Your promise is still open/)]);
});

it('the wake asks for the outcome that concerns the person, and says his answer is not permission to pass on the rest', async () => {
  await ownerSays('The green one. Between us, they are a nuisance.');
  await turn({ content: 'Thanks.' });
  expect(told()).toEqual([expect.stringMatching(/keep it now and give the person the outcome that concerns them.*not by itself permission to pass on anything else the owner said.*unsure.*ask the owner first/)]);
});

it('the standing instructions of the main agent say to tell the person the outcome', () => {
  expect(renderDojoRules(AGENT)).toContain('When the user decides, tell the person the outcome;');
});

it('an answer it passed on in that turn wakes nobody', async () => {
  await ownerSays('The green one.');
  await turn(call('imessage_send', { recipient: FIRST, message: 'The green one is yours.' }), { content: 'Told them.' });
  expect(count("deliveries WHERE tool = 'imessage_send' AND outcome = 'delivered'")).toBe(1);
  expect(told()).toEqual([]);
});

it('a question with no promise behind it wakes nobody', async () => {
  db().prepare("UPDATE work SET state = 'abandoned', closed_at = opened_at WHERE kind = 'commitment'").run();
  await doneByOwner(yours()[0].id);
  expect(told()).toEqual([]);
});

it('the wake is served once, and sends nobody anything by itself', async () => {
  await doneByOwner(yours()[0].id);
  const sent = count("deliveries WHERE channel = 'imessage'");
  await turn({ content: 'Not yet.' });
  expect([count("deliveries WHERE channel = 'imessage'"), nextOwed(AGENT), told().length, promise().state]).toEqual([sent, [], 1, 'open']);
});

it('a person who waits goes before the wake, which serves the request of the person promised', async () => {
  await doneByOwner(yours()[0].id);
  writes('second', 'Hello?', SECOND);
  expect(nextOwed(AGENT).map((i) => [i.kind, i.event?.rootId])).toEqual([['person', undefined], ['clock', 'first']]);
});

it('two questions of one turn wake it when the last one is dealt with', async () => {
  writes('second', 'And the gate and the key?', SECOND);
  await turn(raise('Which gate?'), raise('Which key?'), call('work_open', { kind: 'commitment', description: 'Tell the second neighbour' }), { content: WAITING });
  const card = (q: string) => yours().find((i) => i.asks!.questions.includes(q))!.id;
  await doneByOwner(card('Which gate?'));
  expect(told()).toEqual([]);
  await doneByOwner(card('Which key?'));
  expect(told()).toEqual([expect.stringContaining('Tell the second neighbour')]);
});

it('an answer judged only later, passed on in the turn that read it, wakes nobody', async () => {
  J.judges = true;
  await ownerSays('The green one.');
  await turn(toFirst('The green one is yours.'), { content: 'Told them.' });
  expect(yours()).toHaveLength(1);
  installJudgment(async (name) => (name.startsWith('owner_words/answers') ? { reacts: true } : null));
  await ownerSays('What is the weather?');
  await turn({ content: 'Sunny.' });
  expect([yours().length, told()]).toEqual([0, []]);
});

it('the woken agent can tell the person and close the promise', async () => {
  await doneByOwner(yours()[0].id);
  await turn(toFirst('The green one is yours.'), call('work_close_request', { action: 'commitment', id: promise().id, disposition: 'kept' }), { content: 'Told them.' });
  expect(count(`deliveries WHERE tool = 'imessage_send' AND outcome = 'delivered' AND turn_number = ${AGENT_TURNS()}`)).toBe(1);
  expect(promise().state).toBe('done');
});

it('a promise closed before the wake is served wakes nobody', async () => {
  await doneByOwner(yours()[0].id);
  db().prepare("UPDATE work SET state = 'abandoned', closed_at = opened_at WHERE kind = 'commitment'").run();
  expect(nextOwed(AGENT)).toEqual([]);
});

it('a question asked again in the woken turn still carries a promise that grew from no request', async () => {
  insertEngineEventIfAbsent({ id: 'nightly', agentId: AGENT, content: '[Engine hint: look at the shed list.]', originIntent: 'tracker', work: null });
  await turn(assign('Which list?'), call('work_open', { kind: 'commitment', description: 'Clean up the list' }), { content: 'Which list?' });
  const done = (q: string) => doneByOwner(yours().find((i) => i.asks!.questions.includes(q))!.id);
  await done('Which list?');
  await turn(assign('Is it the long list?'), { content: 'Is it the long list?' });
  await done('Is it the long list?');
  expect(told().slice(-2)).toEqual([expect.stringMatching(/Which list.*Clean up the list/), expect.stringMatching(/the long list.*Clean up the list/)]);
});

it('a request the owner called off wakes nobody', async () => {
  writes('second', 'Which gate is mine?', SECOND);
  await turn(raise('Which gate?'), call('work_open', { kind: 'commitment', description: 'Tell the second neighbour' }), { content: WAITING });
  expect(callOff('ask:second', { deciderAgentId: null }, 'called off by the owner').kind).toBe('decided');
  await doneByOwner(yours().find((i) => i.asks!.questions.includes('Which gate?'))!.id);
  expect(told()).toEqual([]);
});

it('a Stop of the turn that read his answer wakes nobody', async () => {
  await ownerSays('The green one.');
  await turn({ content: '', during: () => { stopFencedRuns.set(AGENT, Date.now()); abortInFlight(AGENT, 'stop', { scope: 'turn' }); } });
  stopFencedRuns.delete(AGENT);
  expect(db().prepare('SELECT exit_reason FROM turns ORDER BY turn_number DESC LIMIT 1').pluck().get()).toBe('stop');
  expect(told()).toEqual([]);
});

const promises = (description: string) => call('work_open', { kind: 'commitment', description });
const asks = (question: string) => turn(raise(question), { content: WAITING });
/** In his own turn the agent asks him in its reply. */
const asksOn = (question: string) => turn(assign(question), { content: question });
/** He answers one question by a reply to it, so no other is taken as answered. */
const repliesTo = (question: string, words: string) => { J.judges = true; return ownerSays(words, card(question)); };
const card = (question: string) => yours().find((i) => i.asks!.questions.includes(question))!.id;
/** The second neighbour is promised something, and the agent asks the owner only after their next line. */
async function promisedThenAsked(...more: string[]): Promise<void> {
  for (const [i, words] of ['Tell them about the gate', ...more].entries()) {
    writes(`gate-${i}`, `Which gate is mine? (${i})`, SECOND);
    await turn(promises(words), { content: 'I will find out.' });
  }
  writes('one-more-line', 'It is the one by the road.', SECOND);
  await asks('Which gate?');
  deliverAll();
}

it('a promise made before the contact wrote once more wakes it once, also when he answers', async () => {
  await promisedThenAsked();
  await repliesTo('Which gate?', 'The left one.');
  await turn({ content: 'Thanks.' });
  expect(told()).toEqual([expect.stringMatching(/answered what you asked: "Which gate\?".*The left one\..*Tell them about the gate/)]);
  await turn({ content: '[no-reply]' });   // the look whether the owner should know of the contact's message is older
  await turn({ content: 'Not yet.' });
  expect([told().length, nextOwed(AGENT)]).toEqual([1, []]);
});

it('of two open promises to that contact only the newest is woken', async () => {
  await promisedThenAsked('Tell them about the key');
  await doneByOwner(card('Which gate?'));
  expect(told()).toEqual([expect.stringContaining('Tell them about the key')]);
});

it('a question with a promise of its own wakes that one alone', async () => {
  writes('key', 'Which key is mine?', SECOND);
  await turn(raise('Which key?'), promises('Tell them about the key'), { content: WAITING });
  writes('gate', 'And which gate?', SECOND);
  await turn(promises('Tell them about the gate'), { content: 'I will find out.' });
  deliverAll();
  await doneByOwner(card('Which key?'));
  expect(told()).toEqual([expect.stringContaining('Tell them about the key')]);
});

it('a promise made on the line the contact wrote after the question comes back too', async () => {
  writes('gate', 'Which gate is mine?', SECOND);
  await asks('Which gate?');
  writes('more', 'Will you tell me?', SECOND);
  await turn(promises('Tell them about the gate'), { content: 'I will.' });
  await doneByOwner(card('Which gate?'));
  expect(told()).toEqual([expect.stringContaining('Tell them about the gate')]);
});

it('an older promise is not woken when the newest has a time of its own', async () => {
  await promisedThenAsked('Tell them about the key');
  db().prepare("UPDATE work SET next_attempt_at = ? WHERE title = 'Tell them about the key'").run(Date.now() + 3_600_000);
  await doneByOwner(card('Which gate?'));
  expect(told()).toEqual([]);
});

it('a question asked for one contact never wakes a promise to another, nor one of the owner a promise to a contact', async () => {
  writes('second', 'Which gate is mine?', SECOND);
  await asks('Which gate?');
  J.judges = true;
  await ownerSays('Tidy the shed list.');
  await asksOn('Which list?');
  await doneByOwner(card('Which gate?'));
  await doneByOwner(card('Which list?'));
  expect(told()).toEqual([]);
});

it('a half answer and a question that follows it up wake it once, after the last question', async () => {
  await repliesTo('Which shed is theirs?', 'One of the green ones.');
  await asksOn('The left green one?');
  expect(told()).toEqual([]);
  await repliesTo('The left green one?', 'Not that one.');
  await asksOn('Then the one at the back?');
  expect(told()).toEqual([]);
  await doneByOwner(card('Then the one at the back?'));
  expect(told()).toEqual([expect.stringMatching(/pressed Done.*"Then the one at the back\?".*Tell the neighbour which shed is theirs/)]);
});

it('two questions that follow a half answer up wake it after both', async () => {
  await repliesTo('Which shed is theirs?', 'One of the green ones.');
  await turn(assign('Left or right?'), assign('Old or new?'), { content: 'Left or right? Old or new?' });
  expect(told()).toEqual([]);
  await doneByOwner(card('Left or right?'));
  expect(told()).toEqual([expect.stringContaining('Tell the neighbour which shed is theirs')]);
});

it('a promise made in the turn that follows a half answer up comes back too', async () => {
  await repliesTo('Which shed is theirs?', 'One of the green ones.');
  await turn(assign('The left green one?'), promises('Paint the left one'), { content: 'The left green one?' });
  await doneByOwner(card('The left green one?'));
  expect(told().join()).toMatch(/Tell the neighbour which shed is theirs/);
  expect(told().join()).toMatch(/Paint the left one/);
});

it('words to the contact beside a follow-up question do not cost them the wake after it', async () => {
  await repliesTo('Which shed is theirs?', 'One of the green ones.');
  await turn(toFirst('One of the green ones. I am asking which.'), assign('Left or right?'), { content: 'Left or right?' });
  expect(told()).toEqual([]);
  await doneByOwner(card('Left or right?'));
  expect(told()).toEqual([expect.stringContaining('Tell the neighbour which shed is theirs')]);
});

it('a question asked on after the promise was kept wakes nobody', async () => {
  await repliesTo('Which shed is theirs?', 'The green one. And I want to sell the car.');
  await turn(toFirst('The green one is yours.'), call('work_close_request', { action: 'commitment', id: promise().id, disposition: 'kept' }), assign('For how much?'), { content: 'For how much?' });
  expect(promise().state).toBe('done');
  await doneByOwner(card('For how much?'));
  expect(told()).toEqual([]);
});

it('a promise from days before the question is not taken for the one it was asked for', async () => {
  writes('last-week', 'Will you paint the fence?', SECOND);
  await turn(promises('Paint the fence'), { content: 'I will.' });
  db().prepare("UPDATE work SET opened_at = opened_at - 6 * 86400000 WHERE title = 'Paint the fence'").run();
  writes('gate', 'Which gate is mine?', SECOND);
  await asks('Which gate?');
  deliverAll();
  await doneByOwner(card('Which gate?'));
  expect(told()).toEqual([]);
});

it('a promise to the contact outlives one made to the owner beside the follow-up question', async () => {
  await promisedThenAsked();
  await repliesTo('Which gate?', 'One by the road.');
  await turn(assign('The left one?'), promises('Order a new lock'), { content: 'The left one?' });
  await doneByOwner(card('The left one?'));
  expect(told().join()).toMatch(/Tell them about the gate/);
});

it('a follow-up question is waited for also when another question of the first turn ended after it was asked', async () => {
  writes('second', 'And the gate and the key?', SECOND);
  await turn(raise('Which gate?'), raise('Which key?'), promises('Tell the second neighbour'), { content: WAITING });
  deliverAll();
  await repliesTo('Which gate?', 'One by the road.');
  await asksOn('The left one?');
  await doneByOwner(card('Which key?'));
  expect(told()).toEqual([]);
  await doneByOwner(card('The left one?'));
  expect(told()).toEqual([expect.stringContaining('Tell the second neighbour')]);
});

it('neither the wait for the last question nor the wake is lost when the database is closed and opened again', async () => {
  await repliesTo('Which shed is theirs?', 'One of the green ones.');
  await asksOn('The left green one?');
  reopenDesk();
  expect(told()).toEqual([]);
  await doneByOwner(card('The left green one?'));
  reopenDesk();
  expect(nextOwed(AGENT).map((i) => [i.kind, i.event?.rootId])).toEqual([['clock', 'first']]);
  await turn(toFirst('The green one is yours.'), call('work_close_request', { action: 'commitment', id: promise().id, disposition: 'kept' }), { content: 'Told them.' });
  expect([told().length, promise().state, nextOwed(AGENT)]).toEqual([1, 'done', []]);
});
