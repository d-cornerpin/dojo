// What an agent needs from the owner is a task of his: `work_open(kind="task", assigned_to="user")` in a real turn puts
// the question in Activity with its channel and holds the agent's task, until he has answered.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
const PHONE = vi.hoisted(() => '+15550100001');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
// The real tools; a text only leaves its delivery row, as the bridge does once it is sent.
vi.mock('../../agent/tools/index.js', async (orig) => {
  const real = await orig<typeof import('../../agent/tools/index.js')>();
  return { ...real, executeTool: async (...a: Parameters<typeof real.executeTool>) => {
    if (a[1].name !== 'imessage_send') return real.executeTool(...a);
    const { recordDelivery } = await import('../../agent/v2/deliveries.js');
    recordDelivery({ agentId: a[0], tool: 'imessage_send', channel: 'imessage', recipientId: PHONE, outcome: 'delivered', payload: { text: a[1].arguments.message as string } } as never);
    const { classifyToolResult } = await import('../../agent/tool-outcome.js');
    return classifyToolResult({ toolCallId: a[1].id, name: a[1].name, content: 'sent', isError: false } as never);
  } };
});
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === PHONE }));
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import { runV2Turn } from '../../agent/v2/loop.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runMigrations } from '../../db/migrations.js';
import { activityRouter } from '../../gateway/routes/activity.js';
import { submitUserMessage } from '../../gateway/routes/chat.js';
import { memoryRouter } from '../../gateway/routes/memory.js';
import { trackerRouter } from '../../gateway/routes/tracker.js';
import { noteHandedCredentialValues } from '../../credentials/secret-values.js';
import { resolveOrCreateConversation } from '../../memory/conversations.js';
import { buildWorkBoardLane } from '../../memory/work-board-lane.js';
import { terminateAgent } from '../../agent/spawner.js';
import { listActivity } from '../../services/activity.js';
import { changesSince } from '../../services/look/changes.js';
import { AGENT, db, freshDesk, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { insertInboundMessageIfAbsent } from '../ask-title.js';
import { holdOf, setHold } from '../done/hold.js';
import { runLadder } from '../done/ladder.js';

const ASK = 'Does Tuesday at 10 suit you?';
let calls = 0;
beforeEach(() => { freshDesk(runMigrations); db().pragma('foreign_keys = ON'); clearPlatformConfigCache(); });

const call = (name: string, args: Record<string, unknown>) => ({ toolCalls: [{ id: `c${++calls}`, name, arguments: args }] });
const assign = (title = ASK, more = {}) => call('work_open', { kind: 'task', assigned_to: 'user', title, ...more });
const turn = async (...steps: typeof model.script) => { model.script.push(...steps); await runV2Turn(AGENT); };
const says = async (words: string) => expect((await submitUserMessage(AGENT, words)).ok).toBe(true);
const texts = (words: string, id: string) => insertInboundMessageIfAbsent({
  id, agentId: AGENT, role: 'user', content: words, channel: 'imessage', senderId: PHONE, authorized: true,
  inboundMeta: JSON.stringify({ channel: 'imessage', accountKind: 'agent', authorized: true, relation: 'owner' }),
  conversationId: resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: null, counterpartyId: PHONE, threadRoot: null }),
} as never);
const yours = () => listActivity({ filter: 'yours', q: '', before: null }).items;
const asked = () => yours().map((i) => [...i.asks!.questions, i.asks!.channel]);
const lastResult = () => (db().prepare("SELECT content FROM messages WHERE role = 'tool' ORDER BY seq DESC LIMIT 1").pluck().get() as string).replace(/\\"/g, '"');
const open = () => db().prepare("SELECT COUNT(*) FROM work WHERE root_kind = 'owner' AND state = 'open'").pluck().get();
const later = (ms = 2000) => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms }); };
const back = () => vi.useRealTimers();
/** A task of the agent's own, given on the Tracker page and served by a turn made of `steps`. */
async function onTask(...steps: typeof model.script): Promise<string> {
  const res = await trackerRouter.request('/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Book the dentist', assignedTo: AGENT }) });
  const id = (await res.json() as { data: { id: string } }).data.id;
  await vi.waitFor(() => expect(db().prepare("SELECT COUNT(*) FROM messages WHERE origin_intent = 'tracker' AND served_by_turn IS NULL").pluck().get()).toBe(1));
  await turn(...steps);
  return id;
}
const resume = (id: string) => call('work_update', { action: 'status', task_id: id, status: 'in_progress' });
const done = (id: string) => activityRouter.request(`/${id}/done`, { method: 'POST' });

it('a question sent by text is in Activity with its channel until he writes there', async () => {
  texts('Make me a dentist appointment', 'in-1');
  await turn(assign(), call('imessage_send', { message: `The dentist has a place. ${ASK}` }), {});
  expect(asked()).toEqual([[ASK, 'imessage']]);
  expect(yours()[0].text).toContain('The dentist has a place.');
  later();
  try {
    texts('Yes, that suits', 'in-2');
    expect(asked()).toEqual([]);
    await turn({ content: 'Booked.' });
    expect(open()).toBe(0);
  } finally { back(); }
});

it('a question with marks is kept in plain words and finds the message that asks it', async () => {
  texts('Make me a dentist appointment', 'in-1');
  await turn(assign('Does **Tuesday at 10** suit you?'), call('imessage_send', { message: 'Does **Tuesday at 10** suit you?' }), call('imessage_send', { message: 'I also found the number.' }), {});
  expect(asked()).toEqual([[ASK, 'imessage']]);
  expect(yours()[0].text).toContain('Tuesday');
});

it('a handed password with marks in it is blanked in the question', async () => {
  noteHandedCredentialValues(AGENT, ['_Ab12cd_']);
  await turn(assign('Is _Ab12cd_ still **right**?'), {});
  expect(db().prepare("SELECT title FROM work WHERE root_kind = 'owner'").pluck().get()).toBe('Is <redacted-credential> still right?');
});

it('words on another subject elsewhere leave a question sent by text standing', async () => {
  texts('Make me a dentist appointment', 'in-1');
  await turn(assign(), call('imessage_send', { message: ASK }), {});
  later();
  try {
    await says('What is the weather?');
    expect(asked()).toHaveLength(1);
    expect((await submitUserMessage(AGENT, 'Yes, it does', undefined, null, undefined, yours()[0].id)).ok).toBe(true);
    expect(asked(), 'Reply in the chat answers it').toEqual([]);
  } finally { back(); }
});

it('a question under a task holds it, and ends when the agent goes on with it', async () => {
  const id = await onTask(assign(), { content: ASK });
  expect(holdOf(id)).toMatchObject({ kind: 'paused', reason: `Waiting for the owner: ${ASK}` });
  expect(asked()).toEqual([[ASK, 'dashboard']]);
  expect((await buildWorkBoardLane(AGENT)).activeTasks).toContain('waiting on the owner to answer');
  later();
  try {
    await says('Yes');
    expect(asked()).toEqual([]);
    expect(holdOf(id), 'the agent judges the answer').not.toBeNull();
    await turn(resume(id), { content: 'Booked.' });
    expect([holdOf(id), open()]).toEqual([null, 0]);
  } finally { back(); }
});

it('a question he was never told is said on his dashboard', async () => {
  await says('Anything new?');
  await turn(assign('Which bank do I use?'), { content: '' });
  expect(yours()).toHaveLength(1);
});

it('a question he was never told keeps its link in his message, and only its title is plain', async () => {
  await says('Anything new?');
  await turn(assign('Shall I order [the red **lamp**](https://example.com/lamp)?'), { content: '' });
  expect(yours().map((i) => i.text)).toEqual(['Shall I order [the red **lamp**](https://example.com/lamp)?']);
  expect(asked()).toEqual([['Shall I order the red lamp?', 'dashboard']]);
});

it('the same question asked again is one task', async () => {
  const id = await onTask(assign(), assign(), { content: ASK });
  expect([open(), holdOf(id)?.kind]).toEqual([1, 'paused']);
});

it('Done ends the question, lifts its pause and tells the agent', async () => {
  const id = await onTask(assign(), { content: ASK });
  expect((await done(yours()[0].id)).status).toBe(200);
  expect([asked(), holdOf(id), open()]).toEqual([[], null, 0]);
  expect(db().prepare("SELECT COUNT(*) FROM messages WHERE content LIKE '%the owner pressed Done%' AND served_by_turn IS NULL").pluck().get()).toBe(1);
  expect((await done('no-such')).status).toBe(404);
});

it('two questions in one message are both there, and one Done ends both', async () => {
  const id = await onTask(assign('Which bank do I use?'), assign('Which roof do you mean?'), { content: 'I need two things from you.' });
  expect(asked()).toEqual([['Which bank do I use?', 'Which roof do you mean?', 'dashboard']]);
  await done(yours()[0].id);
  expect([asked(), holdOf(id), open()]).toEqual([[], null, 0]);
  expect(db().prepare("SELECT content FROM messages WHERE content LIKE '%the owner pressed Done%'").pluck().all()).toEqual([expect.stringMatching(/bank.*roof/)]);
});

it('a question he dealt with is no news for a look', async () => {
  await says('And the bank?');
  await turn(assign('Which bank do I use?'), { content: 'Which bank do I use?' });
  const from = { msgSeq: 1e9, vaultAt: '', vaultId: '', calendarKeys: null, workClosedAt: 0, workId: '', contactAt: '', contactId: '' };
  await done(yours()[0].id);
  const { changes, cursors } = await changesSince(from);
  expect(changes.filter((c) => c.line.includes('bank'))).toEqual([]);
  expect(cursors.workClosedAt, 'and it is passed').toBeGreaterThan(0);
});

it('Done leaves a pause the agent set for someone else', async () => {
  const id = await onTask(assign(), { content: ASK });
  setHold(id, 'paused', 'Waiting for the dentist to call back', AGENT);
  await done(yours()[0].id);
  expect(holdOf(id)?.reason).toBe('Waiting for the dentist to call back');
});

it('a task paused for a vendor stays paused and is not his', async () => {
  const id = await onTask({ content: 'Looking.' });
  await says('Go on');
  await turn(call('work_update', { action: 'status', task_id: id, status: 'paused', notes: 'Waiting for the dentist to call back' }), { content: 'The dentist calls back.' });
  expect(holdOf(id)?.reason).toContain('dentist to call back');
  expect(asked()).toEqual([]);
  expect(open()).toBe(0);
});

it.each([['his question stands', true, 0], ['nothing was asked', false, 1]])('the owner gets a card for a waiting task or not: %s', async (_when, asks, cards) => {
  const id = await onTask(...(asks ? [assign()] : []), { content: ASK });
  if (!asks) {
    await says('Go on');
    await turn(call('work_update', { action: 'status', task_id: id, status: 'paused', notes: 'Waiting for the dentist to call back' }), { content: 'Fine.' });
  }
  await runLadder(Date.now() + 25 * 3600_000);
  expect(db().prepare("SELECT COUNT(*) FROM work_events WHERE work_id = ? AND kind = 'validation_escalated'").pluck().get(id)).toBe(cards);
});

it('a task handed in beside its question is still put before who decides it', async () => {
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('pm', 'PM', 'm', 'idle', '{}', 'ronin')").run();
  const proof = [{ kind: 'remainder', ref: 'the appointment', reason: 'The dentist did not pick up the phone today.' }];
  const task = db().prepare("SELECT id FROM work WHERE title = 'Book the dentist'").pluck();
  const handIn = call('work_update', { action: 'hand_in', outcome: 'cant_be_done', proof, note: 'Not reached' });
  const id = await onTask({ ...assign(), during: () => { handIn.toolCalls[0].arguments.task_id = task.get(); } }, handIn, { content: ASK });
  expect([db().prepare('SELECT state FROM work WHERE id = ?').pluck().get(id), asked()]).toEqual(['handed_in', [[ASK, 'dashboard']]]);
  await runLadder(Date.now() + 25 * 3600_000);
  expect(db().prepare("SELECT COUNT(*) FROM work_events WHERE work_id = ? AND json_extract(payload, '$.entry_kind') = 'ladder_pm'").pluck().get(id)).toBe(1);
});

it('deleting a question lifts the pause it brought', async () => {
  const id = await onTask(assign(), { content: ASK });
  const items = [{ kind: 'task', id: db().prepare("SELECT id FROM work WHERE root_kind = 'owner'").pluck().get() }];
  await memoryRouter.request('/forensic-purge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: 'Tuesday', items }) });
  expect([asked(), holdOf(id)]).toEqual([[], null]);
});

it('a task called off or an agent that ends takes its questions along', async () => {
  const id = await onTask(assign(), { content: ASK });
  await trackerRouter.request(`/tasks/${id}`, { method: 'DELETE' });
  expect(open()).toBe(0);
  await says('And the bank?');
  await turn(assign('Which bank do I use?'), { content: 'Which bank do I use?' });
  expect(open()).toBe(1);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'someone-else')").run();
  db().prepare("UPDATE agents SET classification = 'ronin' WHERE id = ?").run(AGENT);
  clearPlatformConfigCache();
  terminateAgent(AGENT, 'done', true);
  expect(open()).toBe(0);
});

describe('who and what the door takes', () => {
  it('a time belongs to a reminder', async () => {
    await says('Remind me');
    await turn(assign('Call the bank', { scheduled_start: '2099-01-01T10:00' }), { content: 'Fine.' });
    expect(open()).toBe(0);
    expect(lastResult()).toContain('kind="reminder"');
  });
  it('a task of the agent cannot be moved to him', async () => {
    const id = await onTask({ content: 'Looking.' });
    await says('Go on');
    await turn(call('work_update', { action: 'reassign', task_id: id, assigned_to: 'user', cause: 'coordination' }), { content: 'Fine.' });
    expect(lastResult()).toContain('work_open(kind="task", assigned_to="user"');
  });
  it('a helper on work of another agent asks that agent', async () => {
    db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('main', 'Main', 'm', 'idle', '{}', 'sensei')").run();
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'main')").run();
    clearPlatformConfigCache();
    await onTask(assign(), { content: ASK });
    expect(open()).toBe(0);
    expect(lastResult()).toContain('send_to_agent');
  });
});
