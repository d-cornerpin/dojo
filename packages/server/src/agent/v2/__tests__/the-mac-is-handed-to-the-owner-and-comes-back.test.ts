// Whole turns of the main agent with the real Mac tool over the stand-in program: it hands the Mac to the owner through
// Activity, and gets it back by Return, by his words in the chat, or by taking it back. It never waits for its Mac.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
const wake = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: wake }) }));
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());
vi.mock('../../decision-policy.js', async (orig) => ({ ...(await orig<object>()), onTheModel: () => true }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'mac-handed-'));
vi.stubEnv('DOJO_HOME', home);
const { standIn } = await import('../../tools/__tests__/mac-window.js');
const { mode, lines } = standIn(home);
const { runMigrations } = await import('../../../db/migrations.js');
const { submitUserMessage } = await import('../../../gateway/routes/chat.js');
const { activityRouter } = await import('../../../gateway/routes/activity.js');
const { clearPlatformConfigCache } = await import('../../../config/platform.js');
const { setConfigValue } = await import('../../../config/config-value.js');
const { installJudgment } = await import('../../decision-hooks.js');
const { listActivity } = await import('../../../services/activity.js');
const { endOwnerTasksOf } = await import('../../../work/owner-task.js');
const { seedTrackerTask } = await import('../../../work/__tests__/work-fixture.js');
const { claimOccurrence, runsReadyToCloseOnDelivery } = await import('../../../work/occurrences.js');
const { insertEngineEventIfAbsent } = await import('../../../memory/message-store.js');
const { macRequests, recoverBrowserRequests, waitsForHand } = await import('../../browser/handoff.js');
const { closeHelper } = await import('../../mac/helper.js');
const { executeTool, toolResultOf } = await import('../../tools/index.js');
const { endTurnContext, openTurnContext, turnContext } = await import('../../turn-context.js');
const { runV2Turn } = await import('../loop.js');
const { AGENT, db, freshDesk, model, reopenDesk } = await import('./helpers/scripted-turn.js');

const HELPER = 'agent-helper', REASON = 'Finish the sign-in';
let calls = 0, answers = false;
const call = (action: string, rest: object = {}) => ({ toolCalls: [{ id: `call-${++calls}`, name: 'mac_control', arguments: { action, ...rest } }] });
const TELL = { content: 'Please finish the sign-in, then press Return to agent.' };
/** One whole turn; what its Mac calls answered. */
async function turn(...script: typeof model.script): Promise<string[]> {
  const from = db().prepare('SELECT COALESCE(MAX(seq), 0) FROM messages').pluck().get() as number;
  model.script.push(...script);
  await runV2Turn(AGENT);
  return (db().prepare("SELECT content FROM messages WHERE role = 'tool' AND seq > ? ORDER BY seq").pluck().all(from) as string[]).map((row) => JSON.parse(row)[0].content);
}
const says = (words: string) => submitUserMessage(AGENT, words);
const waiting = () => listActivity({ filter: 'yours', q: '', before: null }).items;
const back = (id = waiting()[0].id) => activityRouter.request(`/${id}/return`, { method: 'POST' });
const returns = () => db().prepare("SELECT content, run_id AS run, root_kind AS root FROM messages WHERE origin_intent = 'browser_return'").all() as Array<{ content: string; run: string | null; root: string | null }>;
const by = async (who: string, action: string, rest: object = {}) =>
  toolResultOf(await executeTool(who, { id: `call-${++calls}`, name: 'mac_control', arguments: { action, ...rest } })).content as string;
/** Lets the clock pass the second of the last message, so that the next one is later. */
const later = () => new Promise((r) => setTimeout(r, 1100));
async function handedOver() {
  await says('Get the statement.');
  return turn(call('hand_over', { reason: REASON }), TELL);
}

beforeEach(() => {
  for (const who of [AGENT, HELPER]) endTurnContext(who);
  closeHelper();
  freshDesk(runMigrations);
  clearPlatformConfigCache();
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification, permissions, spawn_depth, created_by) VALUES (?, 'Helper', 'm', 'idle', '{}', 'apprentice', ?, 1, ?)")
    .run(HELPER, JSON.stringify({ system_control: '*' }), AGENT);
  installJudgment(async (name) => (name.startsWith('owner_words/answers') ? { reacts: answers } : null));
  answers = false;
  mode('ok');
  wake.mockClear();
});
afterAll(() => { closeHelper(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); });

it('tells the agent how he gives the Mac back, and sends him to no one page for it', async () => {
  const [told] = await handedOver();
  expect(told).toContain('with Return to agent or by answering in the chat');
  expect(told).not.toContain('Activity');
});

it('stands in Activity as one question with its Return, which calls the agent once to go on', async () => {
  await handedOver();
  expect(waiting().map((i) => [i.asks!.questions, i.mac, i.browser])).toEqual([[[REASON], { live: false }, undefined]]);
  const { id } = waiting()[0];
  expect((await back('another')).status).toBe(404);
  expect((await back(id)).status).toBe(200);
  expect((await back(id)).status).toBe(404);
  expect(waiting()).toEqual([]);
  expect(returns()).toEqual([expect.objectContaining({ content: expect.stringMatching(/from Dojo Mac\] The owner gave the Mac back\. Read mac_control state first/), root: 'ask' })]);
  await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
  const [view] = await turn(call('state'), { content: 'The statement is saved.' });
  expect(view).toContain('City');
  expect(view).not.toContain('hand-over');
});

it('its message says whether the Mac can be opened here: only while Screen Sharing is on in the Dojo', async () => {
  await handedOver();
  const live = async () => ((await (await activityRouter.request('/?filter=yours')).json()) as { data: { items: Array<{ mac?: { live: boolean } }> } }).data.items.map((i) => i.mac);
  expect(await live()).toEqual([{ live: false }]);
  setConfigValue('screen_share_enabled', 'true');
  expect(await live()).toEqual([{ live: true }]);
});

it('an open hand-over never refuses the main agent: each call goes through at once with one line, also under his hand', async () => {
  await handedOver();
  await says('What is on my screen? And press F8.');
  mode('person');
  const out = await turn(call('state'), call('press', { key: 'f8' }), { content: 'Done.' });
  expect(out[0]).toContain('City');
  expect(out[1]).toContain('Pressed f8');
  for (const o of out) expect(o).toMatch(new RegExp(`^The owner may be using this Mac now: the hand-over "${REASON}" is still open\\.[^\\n]*\\n`));
  expect(macRequests()).toHaveLength(1);   // his message did not answer it
});

it('his answer in the chat ends it, and the agent works in that same turn', async () => {
  await handedOver();
  await later();
  await says('Done, go on.');
  answers = true;
  const [view] = await turn(call('state'), { content: 'Going on.' });
  expect(view).toContain('City');
  expect([macRequests(), waiting()]).toEqual([[], []]);
});

it('the agent takes it back: the request goes, and nobody is called', async () => {
  await handedOver();
  await says('I signed in.');
  const [taken, view] = await turn(call('take_back'), call('state'), { content: 'Going on.' });
  expect(taken).toContain('has ended');
  expect(view).not.toContain('hand-over');
  expect([macRequests(), waiting(), returns()]).toEqual([[], [], []]);
});

it('another agent does nothing on the screen meanwhile and says so; it may look', async () => {
  await handedOver();
  openTurnContext(HELPER);
  const before = lines('acts').length;
  expect(await by(HELPER, 'press', { key: 'f9' })).toMatch(/^Error: The owner has this Mac in hand for "Finish the sign-in"\. This step was not done\. Go on/);
  expect(lines('acts')).toHaveLength(before);
  expect(await by(HELPER, 'state')).toContain('City');
  expect(await by(HELPER, 'take_back')).toContain('No hand-over of yours');
  expect(macRequests()).toHaveLength(1);
});

it('a helper that ended during its hand-over leaves the Mac free, with no restart', async () => {
  openTurnContext(HELPER);
  await by(HELPER, 'hand_over', { reason: 'Type the account password' });
  expect(macRequests()).toHaveLength(1);
  endTurnContext(HELPER);
  endOwnerTasksOf(HELPER, 'its agent ended');
  await says('Look at the screen.');
  const [view] = await turn(call('state'), { content: 'Trips is open.' });
  expect(view).toContain('City');
  expect(view).not.toContain('hand-over');
});

it('the main agent may end a helper\'s hand-over, and the helper is called to go on', async () => {
  openTurnContext(HELPER);
  await by(HELPER, 'hand_over', { reason: 'Type the account password' });
  endTurnContext(HELPER);
  await says('I did that for the helper.');
  expect((await turn(call('take_back'), { content: 'Good.' }))[0]).toContain('has ended');
  expect(macRequests()).toEqual([]);
  expect(db().prepare("SELECT agent_id FROM messages WHERE origin_intent = 'browser_return'").pluck().all()).toEqual([HELPER]);
});

it('asked again, the new hand-over takes the place of the old one', async () => {
  await handedOver();
  await says('Not that one.');
  await turn(call('hand_over', { reason: 'Close the update window' }), { content: 'Please close the update window.' });
  expect(waiting().map((i) => i.asks!.questions)).toEqual([['Close the update window']]);
});

it('a restart leaves it standing, and Return still calls the agent', async () => {
  await handedOver();
  reopenDesk();
  recoverBrowserRequests();
  expect(waiting().map((i) => i.mac)).toEqual([{ live: false }]);
  expect((await back()).status).toBe(200);
  recoverBrowserRequests();   // a second restart, before the agent looked
  expect(returns().map((r) => r.content)).toEqual([expect.stringMatching(/The owner gave the Mac back/)]);
});

it('a silent hand-over is told to the owner, and a silent return owes them its result', async () => {
  await says('Get the statement.');
  await turn(call('hand_over', { reason: REASON }), {}, TELL);
  expect(waiting()).toHaveLength(1);
  await back();
  const steers: string[] = [];
  await turn({ content: '[no-reply]' }, { content: 'The statement is saved.', during: () => { steers.push(...turnContext(AGENT)!.state!.steerQueue.fired.map((e) => e.content)); } });
  expect(steers).toEqual(['[Engine: the owner returned the Mac and needs the result or the next step. Write it now.]']);
  expect(listActivity({ filter: 'all', q: '', before: null }).items.some((i) => i.text.includes('statement is saved'))).toBe(true);
});

/** A routine's run whose first turn hands the Mac over; its id. */
async function routineHandsOver(): Promise<string> {
  const now = Date.now();
  seedTrackerTask(db(), { id: 'daily', title: 'Produce invoices', status: 'on_deck', agentId: AGENT, task_kind: 'notify', next_run_at: now, schedule_status: 'waiting', is_paused: 0, repeat_interval: 1, repeat_unit: 'days', attempts: 0 } as never);
  const runId = claimOccurrence({ workId: 'daily', sequence: 1, occurrenceMs: now, nowMs: now, nextRunMs: now + 86400000, agentId: AGENT })!;
  insertEngineEventIfAbsent({ id: 'job', agentId: AGENT, content: 'Run it.', originIntent: 'scheduler', work: { taskId: 'daily', runId, rootKind: 'occurrence', rootId: runId } });
  await turn(call('hand_over', { reason: REASON }), TELL);
  return runId;
}

it('a routine\'s run waits for his Return and goes on as that run', async () => {
  const runId = await routineHandsOver();
  expect(waitsForHand(AGENT, 'daily')).toBe(true);
  await back();
  expect(returns()).toEqual([expect.objectContaining({ run: runId, root: 'occurrence' })]);
  expect(waitsForHand(AGENT, 'daily')).toBe(true);   // until the agent has looked
});

it.each([['his answer in the chat', call('state')], ['the agent in the turn that read him', call('take_back')]])('a routine\'s hand-over ended by %s goes on as that run, and the words that asked for his hand are not its result', async (_by, step) => {
  const runId = await routineHandsOver();
  await later();
  await says('Done, go on.');
  answers = true;
  await turn(step, { content: 'Going on.' });
  expect(macRequests()).toEqual([]);
  expect(returns()).toEqual([expect.objectContaining({ run: runId, root: 'occurrence' })]);
  expect(waitsForHand(AGENT, 'daily')).toBe(true);
  expect(runsReadyToCloseOnDelivery()).toEqual([]);
});

it('a turn that breaks off with an error lets the screen go to the call that waits', async () => {
  await says('Press F8.');
  openTurnContext(HELPER);
  let waits: Promise<string> | undefined, waited = false;
  await turn(call('press', { key: 'f8' }), { during: async () => {
    await by(HELPER, 'press', { key: 'f9' });
    waits = by(HELPER, 'press', { key: 'f9' });
    waited = await Promise.race([waits.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 300))]);
    throw new Error('the model broke off');
  } }).catch(() => undefined);
  expect(waited).toBe(true);
  expect(await waits).toContain('Pressed f9');
});
