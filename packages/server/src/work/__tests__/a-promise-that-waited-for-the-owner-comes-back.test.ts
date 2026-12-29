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
import { AGENT, db } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { insertEngineEventIfAbsent } from '../../memory/message-store.js';
import { homeDir } from '../../home.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { nextOwed } from '../../agent/v2/owed.js';
import { abortInFlight, stopFencedRuns } from '../../agent/shared-state.js';
import { doneByOwner } from '../owner-task.js';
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
