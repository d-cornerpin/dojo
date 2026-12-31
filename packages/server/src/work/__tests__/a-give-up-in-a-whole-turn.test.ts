// Whole turns in which the decision model reads the reply as giving up on what the person asked; the agent is scripted.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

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
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import '../../agent/tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import path from 'node:path';
import { AGENT, db, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { installJudgment } from '../../agent/decision-hooks.js';
import { stoppedAgents } from '../../agent/shared-state.js';
import { homeDir } from '../../home.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { askHelper, call, count, deliverAll, FIRST, openDesk, ownerSays, raise, requestState, results, turn, writes } from './helpers/contact-desk.js';

const GIVE_UP = 'I could not find the total.';
const ASKED = 'I asked the owner for the total.';
const LATER = 'I asked the owner for the total and will let you know.';
const sentTexts = () => db().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = 'auto-route' ORDER BY rowid").pluck().all();
const asks: string[][] = [];
beforeEach(() => {
  openDesk();
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
  asks.length = 0;
  installJudgment(async (purpose, a) => {
    if (purpose !== 'reply_claims') return null;
    asks.push(Object.keys(a.questions));
    const reply = String((a.state as { reply: string }).reply);
    const said: Record<string, boolean> = { gives_up_on_request: reply.includes('could not find') || [ASKED, LATER].includes(reply), promises_later_follow_up: reply === LATER, only_promises_to_start: reply === 'Let me check.',
      told_to_ask_someone: String((a.state as { last_user_message: string }).last_user_message).includes('Please ask the owner') };
    return Object.fromEntries(Object.keys(a.questions).map((k) => [k, said[k] ?? false]));
  });
});
afterEach(() => { vi.unstubAllEnvs(); });
const theyAsk = () => writes('ask', 'What was the total?');

it('the look that finds the answer sends the answer alone', async () => {
  theyAsk();
  await turn(call('vault_search', { query: 'total' }), { content: GIVE_UP }, call('vault_search', { query: 'receipt' }), { content: 'It was 42 euros.' });
  deliverAll();
  expect([sentTexts(), requestState('ask'), model.calls.length]).toEqual([['It was 42 euros.'], 'done', 4]);
});

it('a contact who said to ask the owner is told once, unheld, that the owner has been asked', async () => {
  writes('ask', 'What was the total? Please ask the owner.');
  await turn(raise('What was the total?'), { content: ASKED });
  deliverAll();
  expect([sentTexts(), requestState('ask'), model.calls.length, count("work WHERE root_kind = 'owner' AND state = 'open'")]).toEqual([[ASKED], 'done', 2, 1]);
});

it.each([
  ['the contact only wanted the answer', 'What was the total?', () => [raise('What was the total?')]],
  ['nothing was put to the owner', 'What was the total? Please ask the owner.', () => []],
])('the same reply is held once when %s', async (_what, words, before) => {
  writes('ask', words);
  await turn(...before(), { content: ASKED }, { content: ASKED });
  deliverAll();
  expect([sentTexts(), model.calls.length]).toEqual([[ASKED], before().length + 2]);
});

it.each([['', ''], ['[no-reply]', ''], ['', GIVE_UP], ['[no-reply]', GIVE_UP]])('the note met with "%s", then "%s": the person gets the held words once', async (...next) => {
  theyAsk();
  await turn(raise('Which total?'), { content: GIVE_UP }, ...next.map((content) => ({ content })));
  deliverAll();
  expect([sentTexts(), requestState('ask')]).toEqual([[GIVE_UP], 'done']);
});

it.each([
  ['a failed look', () => [call('file_read', { path: '/no/such/file' })]],
  ['words beside another look', () => [{ content: 'Trying the notes.', ...call('vault_search', { query: 'receipt' }) }]],
])('silence after %s still sends the held words', async (_what, look) => {
  theyAsk();
  await turn({ content: GIVE_UP }, ...look(), { content: '' }, { content: '' });
  deliverAll();
  expect([sentTexts(), requestState('ask')]).toEqual([[GIVE_UP], 'done']);
});

it.each(['', '[no-reply]', GIVE_UP])('the held words take the place of an earlier promise to start when the agent then writes "%s"', async (silence) => {
  theyAsk();
  await turn({ content: 'Let me check.' }, { content: GIVE_UP }, { content: silence }, { content: silence });
  expect(sentTexts()).toEqual([GIVE_UP]);
});

it.each(['', '[no-reply]'])('the held words stay a note when a send tool gave the person the answer and the agent then writes "%s"', async (silence) => {
  theyAsk();
  await turn({ content: GIVE_UP }, call('imessage_send', { recipient: FIRST, message: 'It was 42 euros.' }), { content: silence }, { content: silence });
  expect([count("deliveries WHERE tool = 'imessage_send' AND outcome = 'delivered'"), sentTexts()], results().join(' ')).toEqual([1, []]);
});

it.each(['', '[no-reply]', GIVE_UP])('a line sent before the reply was held does not stand for it when the agent then writes "%s"', async (silence) => {
  theyAsk();
  await turn(call('imessage_send', { recipient: FIRST, message: 'Looking into it.' }), { content: GIVE_UP }, { content: silence }, { content: silence });
  expect(sentTexts()).toEqual([GIVE_UP]);
});

it('after a line sent before the hold and another look, the held words still go out', async () => {
  theyAsk();
  await turn(call('imessage_send', { recipient: FIRST, message: 'Looking into it.' }), { content: GIVE_UP }, call('vault_search', { query: 'receipt' }), { content: '' }, { content: '' });
  expect(sentTexts()).toEqual([GIVE_UP]);
});

it.each([
  ['a promise to start', () => ({ content: 'Let me check.' })],
  ['a line sent with a send tool', () => call('imessage_send', { recipient: FIRST, message: 'Looking into it.' })],
])('after %s, the held words go out when the second look ends the turn by handing on', async (_what, first) => {
  theyAsk();
  await turn(first(), { content: GIVE_UP }, askHelper());
  expect(sentTexts()).toEqual([GIVE_UP]);
});

it('a give-up written after a message that came later than the reply leaves that reply standing', async () => {
  theyAsk();
  await turn({ content: 'Let me check.' }, { ...call('vault_search', { query: 'total' }), during: () => writes('next', 'Never mind.') }, { content: GIVE_UP }, { content: GIVE_UP });
  expect(sentTexts()).toEqual(['Let me check.']);
});

it.each(['', '[no-reply]'])('on the dashboard the held words are the one reply when the agent then writes "%s"', async (silence) => {
  const id = await ownerSays('What was the total?');
  await turn({ content: GIVE_UP }, { content: silence }, { content: silence });
  expect([count(`messages WHERE role = 'assistant' AND content = '${GIVE_UP}'`), requestState(id)]).toEqual([1, 'done']);
});

it('a Stop in the second look sends nothing', async () => {
  theyAsk();
  await turn({ content: GIVE_UP }, { content: '', during: () => { stoppedAgents.add(AGENT); } });
  stoppedAgents.delete(AGENT);
  expect(sentTexts()).toEqual([]);
});

it('a message that comes in the second look keeps its own turn', async () => {
  theyAsk();
  await turn({ content: GIVE_UP }, { content: GIVE_UP, during: () => writes('next', 'Never mind.') });
  deliverAll();
  expect([requestState('ask'), requestState('next'), sentTexts()]).toEqual(['done', 'open', [GIVE_UP]]);
});

it('with a later promise in the same words, the two checks cost two passes at most and the reply goes out once', async () => {
  theyAsk();
  await turn(...Array.from({ length: 5 }, () => ({ content: LATER })));
  expect(sentTexts()).toEqual([LATER]);
  expect(model.calls.length).toBeLessThanOrEqual(3);
});

it.each([['a person', ''], ['a person', '[no-reply]'], ['another Dojo', ''], ['another Dojo', '[no-reply]']])('held words to %s that promise a later word are checked for it when the agent then writes "%s"', async (who, silence) => {
  theyAsk();
  if (who === 'another Dojo') db().prepare("UPDATE messages SET inbound_meta = json_set(inbound_meta, '$.senderIsAgent', json('true')) WHERE id = 'ask'").run();
  await turn({ content: LATER }, ...Array.from({ length: 4 }, () => ({ content: silence })));
  expect([sentTexts(), count("messages WHERE role = 'system' AND content LIKE '%promised to follow up later%'")]).toEqual([[LATER], 1]);
});

it('after real mail searches the same reply is asked about once and goes out', async () => {
  const accounts = await import('../../google/accounts.js');
  const google = await import('../../google/tools-read.js');
  const list = vi.spyOn(accounts, 'listGoogleAccounts').mockImplementation((kind) => kind === 'agent'
    ? [{ id: 'g1', email: 'agent@example.com', connected: true, enabledServices: ['gmail'] }] as never : []);
  const search = vi.spyOn(google, 'searchMailForAccount').mockResolvedValue({
    ok: true, total: 2, unfetched: [], nextPageToken: 'more', items: ['x1', 'x2'].map((id) => ({
      id, from: 'Pat', to: '', subject: 'Order ' + id, dateSortMs: Date.now(), dateDisplay: 'Today', snippet: '', read: true,
    })),
  } as never);
  try {
    theyAsk();
    const look = (query: string) => call('email_search', { query, limit: 2, days: 0 });
    await turn(look('coast OR receipt'), look('shore'), { content: GIVE_UP }, { content: GIVE_UP });
    expect(search).toHaveBeenCalledTimes(2);
    expect(results().join(' ')).toContain('More may match');
    expect(asks.filter((q) => q.includes('gives_up_on_request'))).toHaveLength(1);
    expect([sentTexts(), model.calls.length]).toEqual([[GIVE_UP], 4]);
  } finally { list.mockRestore(); search.mockRestore(); }
});

it('a turn already told that its searches came back empty is not told a second time to look', async () => {
  theyAsk();
  const empty = (pattern: string) => call('history_search', { pattern });
  await turn(empty('qzxv'), empty('qzxw'), { content: GIVE_UP }, { content: GIVE_UP });
  deliverAll();
  expect([sentTexts(), model.calls.length, count("messages WHERE role = 'system' AND content LIKE '%came back empty or refused%'")]).toEqual([[GIVE_UP], 3, 1]);
});
