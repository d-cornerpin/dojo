// A line said while the turn's command still runs is not the answer: the request stays open, the command's end serves it again in
// its own conversation, and the reply written then reaches the person where they asked. Whole turns with real slow commands.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => './helpers/scripted-turn.js');
const spoken = vi.hoisted(() => [] as string[]);
const shown = vi.hoisted(() => [] as Array<{ type: string; messageId?: string; done?: boolean }>);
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
vi.mock('../../../twilio/call-session.js', async (orig) => ({ ...(await orig<object>()), getCallSession: () => ({
  isEnded: () => false, getSpeechGeneration: () => 0, dropQueuedSpeech: () => {}, queueAgentSay: async (text: string) => { spoken.push(text); return true; },
}) }));
vi.mock('../../../gateway/ws.js', async (orig) => {
  const real = await orig<typeof import('../../../gateway/ws.js')>();
  return { ...real, broadcast: (e: Parameters<typeof real.broadcast>[0]) => { shown.push(e as (typeof shown)[number]); return real.broadcast(e); } };
});
vi.mock('../../../logger.js', async () => (await import(H)).loggerMock());

import '../../tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import { AGENT, cards, db, model, reopenDesk } from './helpers/scripted-turn.js';
import { ANSWER, LINE, commandEnds, notices, readRuns, runs, search, sent, steers, useSlowCommands, verdicts } from './helpers/slow-command.js';
import { nextOwed, stoppedRequestsOf } from '../owed.js';
import { tellAgentsOfCommandsCutByRestart } from '../../background-commands.js';
import { turnContext } from '../../turn-context.js';
import { getRecentMessages } from '../../../memory/store.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { worksForPerson } from '../../../screen-share/work.js';
import { listActivity } from '../../../services/activity.js';
import { call, deliverAll, FIRST, OWNER_PHONE, ownerSays, requestState, results, SECOND, turn, writes } from '../../../work/__tests__/helpers/contact-desk.js';

const ASKED = 'What was the total?';
const inboundMeta = {
  imessage: {}, sms: { smsFromNumber: FIRST, smsToNumber: '+15550100009' }, teams: { chatId: 'chat-1' }, phone: { phoneFromNumber: FIRST, phoneCallSid: 'CA1' },
};
type Channel = keyof typeof inboundMeta;
function asksBy(channel: Channel): string {
  if (channel === 'imessage') writes('ask', ASKED);
  else insertInboundMessageIfAbsent({ id: 'ask', agentId: AGENT, role: 'user', content: ASKED, channel, senderId: FIRST, authorized: true,
    inboundMeta: JSON.stringify({ channel, sender: FIRST, recipientAddress: FIRST, chatType: 'dm', accountKind: 'agent', authorized: true, relation: 'known_contact', ...inboundMeta[channel] }),
    conversationId: resolveOrCreateConversation(AGENT, { channel, provider: null, counterpartyId: FIRST, threadRoot: null }) } as never);
  return 'ask';
}
const told = () => db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND lane = 'owner' AND content NOT LIKE '[{%' ORDER BY seq").pluck().all();
const inActivity = () => listActivity({ filter: 'all', q: '', before: null }).items.map((i) => i.text);

useSlowCommands();
beforeEach(() => {
  spoken.length = 0;
  shown.length = 0;
  db().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ grants: { v: 1, tools: { categories: '*' }, integrations: { plaud: true, credentials: true, google: { agent: 'none', user: 'none' }, microsoft: { agent: 'none', user: 'none' } },
    channels: { master: true, imessage: 'all', sms: 'all', voice: 'all', email: 'all', teams: 'all' }, techniques: '*' } }), AGENT);
  for (const key of ['twilio_sms_approved_senders', 'teams_approved_senders']) db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, JSON.stringify([{ address: FIRST, name: 'First' }]));
});

describe.each(['imessage', 'sms', 'teams', 'phone'] as const)('asked by %s', (channel) => {
  it('the reply written after the result reaches the person there, once, and only it closes the request', async () => {
    const id = asksBy(channel);
    await turn(search(1), { content: LINE });
    deliverAll();
    expect([requestState(id), nextOwed(AGENT)]).toEqual(['blocked', []]);   // nor is the owner asked about yet as answered
    await commandEnds();
    expect(notices()[0]).toContain('Your written reply reaches the person who asked.');
    await turn({ content: ANSWER });
    if (channel === 'phone') expect(spoken.slice(1)).toEqual([LINE, ANSWER])   // the first is the call's own filler;
    else expect(db().prepare("SELECT tool, channel, json_extract(payload_json, '$.text') AS text FROM deliveries WHERE payload_json IS NOT NULL ORDER BY rowid").all())
      .toEqual([{ tool: 'engine-ack', channel, text: LINE }, { tool: 'auto-route', channel, text: ANSWER }]);
    deliverAll();
    expect(requestState(id)).toBe('done');
    expect(told()).toEqual([LINE, ANSWER]);
    // Only the question whether the owner must know of a contact's message is left to serve, asked once and after the answer.
    expect(nextOwed(AGENT).map((i) => i.event?.originIntent)).toEqual(channel === 'phone' ? [] : ['owner_should_know']);
  });
});

it('asked in the dashboard, the request stands open and only the answer comes to Activity', async () => {
  const id = await ownerSays(ASKED);
  await turn(search(1), { content: LINE });
  expect([requestState(id), inActivity(), model.calls.length]).toEqual(['blocked', [], 2]);
  // The line's own bubble is closed, as an answer's is: one end for each of the turn's two model answers.
  expect(shown.filter((e) => e.type === 'chat:chunk' && e.done)).toHaveLength(2);
  await commandEnds();
  let forHim = false;   // so on the Mac's screen that turn goes before a routine's
  await turn({ content: ANSWER, during: () => { forHim = worksForPerson(AGENT); } });
  expect(forHim).toBe(true);
  expect([requestState(id), told(), inActivity(), nextOwed(AGENT)]).toEqual(['done', [LINE, ANSWER], [ANSWER], []]);
});

it('an agent that stays silent after the result is asked once for the answer', async () => {
  const id = asksBy('imessage');
  await turn(search(1), { content: LINE });
  await commandEnds();
  const before = model.calls.length;
  await turn({ content: '[no-reply]' }, { content: ANSWER });
  deliverAll();
  expect([model.calls.length - before, sent('auto-route'), requestState(id)]).toEqual([2, [ANSWER], 'done']);
  expect(steers().filter((s) => s.includes(LINE))).toHaveLength(1);
});

it('a line that claims a note on the list nobody made is held like any reply, and only the corrected line reaches the person', async () => {
  const id = asksBy('imessage');
  await turn(search(1), { content: 'The follow-up is on your list.', during: () => { verdicts.claims_promise_recorded = true; } },
    { content: LINE, during: () => { verdicts.claims_promise_recorded = false; } });
  expect([sent('engine-ack'), told(), model.calls.length, requestState(id)]).toEqual([[LINE], [LINE], 3, 'blocked']);
  await commandEnds();
  await turn({ content: ANSWER });
  deliverAll();
  expect([sent('auto-route'), requestState(id)]).toEqual([[ANSWER], 'done']);
});

it('a line said beside a call and written again to close the turn is still a line', async () => {
  const id = asksBy('imessage');
  await turn(search(2), { ...call('shell', { script: 'echo x' }), content: LINE }, { content: LINE }, { content: '[no-reply]' });
  deliverAll();
  expect([sent('engine-ack'), sent('auto-route'), requestState(id)]).toEqual([[LINE], [], 'blocked']);
  await commandEnds();
  await turn({ content: ANSWER });
  deliverAll();
  expect([sent('auto-route'), requestState(id)]).toEqual([[ANSWER], 'done']);
});

it('a line written after calls were held for it, while the command still runs, ends the turn and waits for the result', async () => {
  const id = asksBy('imessage');
  await turn(search(3), readRuns(), readRuns(), { content: LINE }, { content: 'one more' });
  deliverAll();
  expect(results().filter((r) => r.includes('nothing ran'))).toHaveLength(1);
  expect([sent('engine-ack'), model.calls.length, requestState(id)]).toEqual([[LINE], 4, 'blocked']);
  await commandEnds();
  model.script.length = 0;
  await turn({ content: ANSWER });
  deliverAll();
  expect([sent('auto-route'), requestState(id)]).toEqual([[ANSWER], 'done']);
});

it('a line sent with the send tool is no answer either', async () => {
  const id = asksBy('imessage');
  await turn(search(1), call('imessage_send', { recipient: FIRST, message: LINE }), { content: '[no-reply]' });
  expect(requestState(id)).toBe('blocked');
  await commandEnds();
  await turn({ content: ANSWER });
  deliverAll();
  expect([sent('auto-route'), requestState(id)]).toEqual([[ANSWER], 'done']);
});

it('an agent that says nothing while it runs is asked for a line, and no card calls the request given up', async () => {
  const id = asksBy('imessage');
  await turn(search(1), { content: '[no-reply]' }, { content: '[no-reply]' });
  expect([requestState(id), cards(), told()]).toEqual(['blocked', [], []]);
  await commandEnds();
  await turn({ content: ANSWER });
  expect(sent('auto-route')).toEqual([ANSWER]);
});

it('a second message while it runs is answered in its own turn and does not start the command again', async () => {
  const id = asksBy('imessage');
  await turn(search(2), { content: LINE });
  writes('second', 'And what is 12 times 9?');
  await turn({ content: '108.' });
  deliverAll();
  expect([requestState(id), requestState('second')]).toEqual(['blocked', 'done']);
  expect(nextOwed(AGENT).map((i) => i.event?.originIntent)).toEqual(['owner_should_know']);   // the held request is not served
  await commandEnds();
  await turn({ content: ANSWER });
  deliverAll();
  expect([sent('auto-route'), requestState(id), runs()]).toEqual([['108.', ANSWER], 'done', ['started', 'ended']]);
});

const NOT_YET = "Not yet, it still runs. I'll report the total as soon as it finishes.";
describe.each(['imessage', 'dashboard'] as const)('asked later on %s whether it is done', (channel) => {
  it.each(['still runs', 'has just ended'])('"not yet, I will report" goes out as written when the command %s, and the report comes once', async (when) => {
    const id = channel === 'imessage' ? asksBy(channel) : await ownerSays(ASKED);
    await turn(search(2), { content: LINE });
    const second = 'Is it done yet?', before = model.calls.length;
    const later = channel === 'imessage' ? (writes('second', second), 'second') : await ownerSays(second);
    verdicts.promises_later_follow_up = true;
    await turn({ content: NOT_YET, during: when === 'has just ended' ? commandEnds : undefined });
    deliverAll();
    expect([steers(), told(), requestState(later), model.calls.length - before]).toEqual([[], [LINE, NOT_YET], 'done', 1]);
    verdicts.promises_later_follow_up = false;
    await commandEnds();
    await turn({ content: ANSWER });
    deliverAll();
    expect([told(), requestState(id), cards()]).toEqual([[LINE, NOT_YET, ANSWER], 'done', []]);
    if (channel === 'imessage') expect(sent('auto-route')).toEqual([NOT_YET, ANSWER]);
  });
});

it('a later promise to one person is not kept by the command another person waits on', async () => {
  asksBy('imessage');
  await turn(search(2), { content: LINE });
  writes('second', 'Will you remind me about Friday?', SECOND);
  verdicts.promises_later_follow_up = true;
  await turn({ content: 'I will remind you on Friday.' }, { content: '[no-reply]' });
  expect(steers()).toEqual([expect.stringContaining('promised to follow up later')]);
});

it('the owner who asked in the dashboard may ask by iMessage whether it is done', async () => {
  await ownerSays(ASKED);
  await turn(search(2), { content: LINE });
  writes('second', 'Is it done yet?', OWNER_PHONE);
  verdicts.promises_later_follow_up = true;
  await turn({ content: NOT_YET });
  expect([steers(), told()]).toEqual([[], [LINE, NOT_YET]]);
});

it('a later promise is looked at again once the result was told, also while a server of the agent runs', async () => {
  asksBy('imessage');
  await turn(call('shell', { script: 'sleep 3', background: true }), search(1), { content: LINE });
  await vi.waitFor(() => { expect(notices()[0]).toContain('the total is 42'); }, 10_000);
  await turn({ content: ANSWER });
  writes('second', 'And the piano lesson?');
  verdicts.promises_later_follow_up = true;
  await turn({ content: 'I will remind you on Friday.' }, { content: '[no-reply]' });
  expect(steers()).toEqual([expect.stringContaining('promised to follow up later')]);
});

it('a command that ended before the line was written brings the answer all the same, once', async () => {
  const id = await ownerSays(ASKED);
  await turn(search(1), { ...call('shell', { script: 'sleep 1.5' }), content: LINE }, { content: LINE });
  expect([notices().length, requestState(id)]).toEqual([1, 'open']);
  await turn({ content: ANSWER });
  expect([told().at(-1), requestState(id), nextOwed(AGENT)]).toEqual([ANSWER, 'done', []]);
});

it('a reply beside a server the agent itself put in the background is the answer, and its other promise is still looked at', async () => {
  const id = asksBy('imessage');
  verdicts.promises_later_follow_up = true;
  await turn(call('shell', { script: 'sleep 2', background: true }), { content: 'It runs. I will remind you on Friday.' }, { content: '[no-reply]' });
  deliverAll();
  expect([steers().length, requestState(id)]).toEqual([1, 'done']);
});

it('a card the agent opened for the request does not keep the result from being answered', async () => {
  const id = asksBy('imessage');
  await turn(call('work_open', { kind: 'task', title: 'Find the total', goal: 'The total is found and told to the person who asked.' }), search(1), { content: LINE });
  expect(db().prepare("SELECT state FROM work WHERE kind = 'task'").pluck().all()).toEqual(['claimed']);
  expect(requestState(id)).toBe('blocked');
  await commandEnds();
  await turn({ content: ANSWER });
  deliverAll();
  expect([sent('auto-route'), requestState(id)]).toEqual([[ANSWER], 'done']);
});

it('of two slow commands in separate answers with no line between them only the first moves, and the answer reaches the person', async () => {
  const id = asksBy('imessage');
  await turn(search(1), call('shell', { script: 'sleep 1.5; echo second-part' }), { content: LINE });
  expect(results()[1]).toContain('second-part');
  expect([notices().length, requestState(id)]).toEqual([1, 'open']);
  await turn({ content: ANSWER });
  deliverAll();
  expect([sent('auto-route'), requestState(id)]).toEqual([[ANSWER], 'done']);
});

it('the end of a job the agent itself put in the background does not serve a request that waits on another command', async () => {
  const id = asksBy('imessage');
  await turn(call('shell', { script: 'sleep 0.8; echo side', background: true }), search(2), { content: LINE });
  await commandEnds();
  expect([requestState(id), notices()[0]]).toEqual(['blocked', expect.stringContaining('side')]);
  await vi.waitFor(() => { expect(requestState(id)).toBe('open'); }, 10_000);
  await turn({ content: ANSWER });
  deliverAll();
  expect([sent('auto-route'), requestState(id)]).toEqual([[ANSWER], 'done']);
});

it('Stop still reaches the held request, also after a later message was answered, and the result is in view when it is served again', async () => {
  const id = asksBy('imessage');
  await turn(search(2), { content: LINE });
  expect(stoppedRequestsOf(AGENT).asks).toEqual([`ask:${id}`]);
  writes('second', 'And what is 12 times 9?');
  await turn({ content: '108.' });
  deliverAll();
  expect(stoppedRequestsOf(AGENT).asks).toContain(`ask:${id}`);
  await commandEnds();
  let view = '';
  await turn({ content: ANSWER, during: () => { view = JSON.stringify(getRecentMessages(AGENT, 50, turnContext(AGENT)!.pickupSeq!)); } });
  expect(view).toContain('first-line\\nthe total is 42');
});

it('a restart that cuts the command serves the request again, with the fact in view', async () => {
  const id = asksBy('imessage');
  await turn(search(3), { content: LINE });
  reopenDesk();
  await tellAgentsOfCommandsCutByRestart();
  expect(requestState(id)).toBe('open');
  await turn({ content: 'A restart cut the search.' });
  expect(sent('auto-route')).toEqual(['A restart cut the search.']);
});
