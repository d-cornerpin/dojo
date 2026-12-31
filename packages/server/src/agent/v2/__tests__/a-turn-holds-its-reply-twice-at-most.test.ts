// Whole turns whose finished replies trip one check after another: how many agent calls the checks may cost together, and
// what the person gets. The decision model's verdicts and the agent are scripted.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => './helpers/scripted-turn.js');
vi.mock('../../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === '+15550100001' }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../../logger.js', async () => (await import(H)).loggerMock());

import '../../tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import path from 'node:path';
import { AGENT, db, model } from './helpers/scripted-turn.js';
import { installJudgment } from '../../decision-hooks.js';
import { homeDir } from '../../../home.js';
import { plantImsg } from '../../../services/__tests__/imsg-stand-in.js';
import { call, FIRST, openDesk, SECOND, turn, writes } from '../../../work/__tests__/helpers/contact-desk.js';

const UNSENT = 'I have not sent it to Second.', SAVED = 'I saved it in my notes.', LOGGED = 'The follow-up is on your list.';
const CHOICE = 'Do you want the red one, the green one, or the blue one?';
const STARTING = 'Let me check.', GIVE_UP = 'I could not find the total.', ANSWER = 'It was 42 euros.';

const texted = () => db().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = 'auto-route' ORDER BY rowid").pluck().all();
const steers = () => db().prepare("SELECT content FROM messages WHERE role = 'system' AND (content LIKE '[System%' OR content LIKE '[Engine%') ORDER BY seq").pluck().all() as string[];
/** The replies the decision model was asked about. */
const judged: string[] = [];

beforeEach(() => {
  openDesk();
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
  judged.length = 0;
  installJudgment(async (purpose, a) => {
    if (purpose !== 'reply_claims') return null;
    const reply = String((a.state as { reply: string }).reply);
    judged.push(reply);
    const said: Record<string, boolean> = {
      claims_saved_or_written: reply.includes(SAVED), claims_promise_recorded: reply.includes(LOGGED),
      only_promises_to_start: reply === STARTING, gives_up_on_request: reply === GIVE_UP,
    };
    return Object.fromEntries(Object.keys(a.questions).map((k) => [k, said[k] ?? false]));
  });
  db().prepare(`INSERT INTO deliveries (id, agent_id, tool, channel, recipient_id, recipient_display, outcome, created_at)
    VALUES ('earlier', ?, 'imessage_send', 'imessage', ?, 'Second', 'delivered', datetime('now', '-10 minutes'))`).run(AGENT, SECOND);
  writes('ask', 'What was the total?');
});
afterEach(() => { vi.unstubAllEnvs(); });
const says = (...replies: string[]) => turn(...replies.map((content) => ({ content })));

it('three wrong facts in one reply are told in one hold, and the same reply then goes out', async () => {
  const all = [UNSENT, SAVED, LOGGED].join(' ');
  await says(all, all, all, all);
  expect([texted(), model.calls.length]).toEqual([[all], 2]);
  expect(steers()).toHaveLength(1);
  for (const fact of ['the record shows', 'nothing was saved', 'commitment is recorded']) expect(steers()[0]).toContain(fact);
});

it('after a form check and a fact, the third reply is sent as written and nothing is asked about it', async () => {
  await says(CHOICE, UNSENT, SAVED, ANSWER);
  expect([texted(), model.calls.length, judged]).toEqual([[SAVED], 3, [CHOICE, UNSENT]]);
});

it('a third fault the records alone show does not hold the reply either', async () => {
  const quote = 'He wrote "the total was exactly forty two euros and nothing more".';
  await turn(call('get_current_time', {}), { content: UNSENT }, { content: SAVED }, { content: quote }, { content: ANSWER });
  expect([texted(), model.calls.length]).toEqual([[quote], 4]);
});

it('a promise to start counts as one of the two', async () => {
  await says(STARTING, UNSENT, SAVED, ANSWER);
  expect([texted(), model.calls.length, judged]).toEqual([[SAVED], 3, [STARTING, UNSENT]]);
});

it.each([['a form check', CHOICE], ['a second look', GIVE_UP]])('%s never takes the second place', async (_what, reply) => {
  await says(UNSENT, reply, ANSWER);
  expect([texted(), model.calls.length]).toEqual([[reply], 2]);
});

it('a turn told of its dead end is not asked to look again', async () => {
  const look = (query: string) => call('history_search', { query });
  await turn(look('zebra'), look('giraffe'), { content: GIVE_UP }, { content: ANSWER });
  expect(steers().join()).toContain('came back empty');
  expect([texted(), model.calls.length]).toEqual([[GIVE_UP], 3]);
});

it('a short answer after a promise to start goes out at once: the promise was no answer', async () => {
  await says(STARTING, ANSWER, '[no-reply]');
  expect([texted(), model.calls.length]).toEqual([[ANSWER], 2]);
});

it('with both spent, silence still gets the required reply, once', async () => {
  await says(UNSENT, SAVED, '[no-reply]', ANSWER);
  expect([texted(), model.calls.length]).toEqual([[ANSWER], 4]);
});

it('with both spent, a closing line after a sent answer is still held, once', async () => {
  await turn({ content: UNSENT }, { content: SAVED }, call('imessage_send', { recipient: FIRST, message: ANSWER }), { content: 'All set.' }, { content: '[no-reply]' }, { content: ANSWER });
  expect([texted(), model.calls.length]).toEqual([[], 5]);
});

it('a held closing line counts among the replies examined: a third is never asked about', async () => {
  const send = call('imessage_send', { recipient: FIRST, message: ANSWER });
  await turn(send, { content: SAVED }, { content: 'All set.' }, { content: LOGGED }, { content: ANSWER });
  expect([texted(), model.calls.length, judged]).toEqual([[LOGGED], 4, [SAVED, 'All set.']]);
});

it('a turn that needed the required reply has no closing line held after it', async () => {
  await turn({ content: '[no-reply]' }, call('imessage_send', { recipient: FIRST, message: ANSWER }), { content: 'All set.' }, { content: '[no-reply]' });
  expect([texted(), model.calls.length]).toEqual([['All set.'], 3]);
});
