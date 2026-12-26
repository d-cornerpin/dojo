// What an agent says last on a task the owner made, gave or sent back on the Tracker page is an answer to him, so it is
// in Activity unless it was before him. The task goes through the real route, the turn through `runV2Turn`.
import { beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/tools/index.js', async (orig) => (await import(H)).toolsMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import { runV2Turn } from '../../agent/v2/loop.js';
import { announceReassignment, redriveWithoutReply } from '../../agent/agent-notice.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runMigrations } from '../../db/migrations.js';
import { trackerRouter } from '../../gateway/routes/tracker.js';
import { createTask } from '../../tracker/schema.js';
import { engineHandIn } from '../../work/done/hand-in.js';
import { AGENT, db, freshDesk, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { listActivity, markBeforeHim } from '../activity.js';

const HELPER = 'helper';
const ASKS = 'The 8:10 or the 9:40 train?';
beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification, parent_agent) VALUES (?, 'Travel Desk', 'm', 'idle', '{}', 'ronin', ?)").run(HELPER, AGENT);
  clearPlatformConfigCache();
});

const owner = async (method: string, path: string, body: object): Promise<string> => {
  const res = await trackerRouter.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await res.json() as { ok: boolean; error?: string; data: { id: string } };
  expect(answer.ok, answer.error).toBe(true);
  return answer.data.id;
};
const wakes = (agent: string): number => db().prepare("SELECT COUNT(*) FROM messages WHERE agent_id = ? AND origin_intent = 'tracker' AND served_by_turn IS NULL").pluck().get(agent) as number;
/** The wake is served in a whole turn that ends with `says`; returns that message. */
const works = async (agent: string, says: string): Promise<string> => {
  await vi.waitFor(() => expect(wakes(agent)).toBe(1));
  model.script.push({ content: says });
  await runV2Turn(agent);
  return db().prepare('SELECT id FROM messages WHERE agent_id = ? AND content = ?').pluck().get(agent, says) as string;
};
const texts = () => listActivity({ filter: 'all', q: '', before: null }).items.map((i) => i.text);
const agentsTask = (assignedTo: string) => createTask({ title: 'Book the train', assignedTo, createdBy: AGENT, origin: { kind: 'engine', sourceMessageId: null, turn: null, convKey: null } } as never);

it.each([['a helper', HELPER], ['the main agent', AGENT]])('holds the question of %s on a task he made', async (_who, agent) => {
  await owner('POST', '/tasks', { title: 'Book the train', assignedTo: agent });
  await works(agent, ASKS);
  expect(texts()).toEqual([ASKS]);
});

it('holds one on a task he gave to another agent', async () => {
  const id = agentsTask(AGENT);
  await owner('PUT', `/tasks/${id}`, { assignedTo: HELPER });
  await works(HELPER, ASKS);
  expect(texts()).toEqual([ASKS]);
});

it('holds one on work he sent back, and not what was said before', async () => {
  const id = agentsTask(HELPER);
  await redriveWithoutReply({ toAgentId: HELPER, fromAgentId: AGENT, taskId: id, content: 'Start it now.' });
  await works(HELPER, 'No seat is left.');
  db().prepare('UPDATE messages SET created_at = created_at - 60000').run();
  expect(engineHandIn(id, 'no seat was left', { outcome: 'cant_be_done' }).kind).toBe('handed_in');
  await owner('POST', `/tasks/${id}/decision`, { verdict: 'send_back', reason: 'Not the night train' });
  await works(HELPER, ASKS);
  expect(texts()).toEqual([ASKS]);
});

it('holds one after a later wake of the Dojo on his task', async () => {
  const id = await owner('POST', '/tasks', { title: 'Book the train', assignedTo: HELPER });
  await works(HELPER, 'Looking.');
  await redriveWithoutReply({ toAgentId: HELPER, fromAgentId: AGENT, taskId: id, content: 'Go on.' });
  await works(HELPER, ASKS);
  expect(texts()).toEqual([ASKS, 'Looking.']);
});

it('leaves out one that was before him, and a report on a task an agent gave', async () => {
  await owner('POST', '/tasks', { title: 'Book the train', assignedTo: HELPER });
  markBeforeHim([await works(HELPER, ASKS)], true);
  announceReassignment({ taskId: agentsTask(HELPER), fromAgentId: AGENT, toAgentId: HELPER, byAgentId: AGENT });
  await works(HELPER, 'Booked.');
  expect(texts()).toEqual([]);
});
