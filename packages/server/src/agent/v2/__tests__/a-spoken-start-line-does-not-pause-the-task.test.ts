// A spoken turn does not wait for the judgment of whether the words are work. When that judgment lands only after the
// agent's start line, the task of the request still goes on: it is not parked as waiting for a reply.
import { it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';
import { runV2Turn } from '../loop.js';
import { REPLY_HOLD_REASON } from '../answered-edge.js';
import { installJudgment } from '../../decision-hooks.js';
import { setPlatformConfig } from '../../../config/platform.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { openTrackerTask } from '../../../work/tracker-store.js';
import { writeAssignee } from '../../../work/row-authority.js';
import { runMigrations } from '../../../db/migrations.js';

const SERVICE = 'agent-service';

beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare(`INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'Service', 'm', 'idle', '{}')`).run(SERVICE);
  setPlatformConfig('pm_agent_id', SERVICE);
});

it.each([[true, null], [false, REPLY_HOLD_REASON]])('work judged %s after the answer: the hold is %s', async (isWork, hold) => {
  let land: () => void = () => {};
  installJudgment((question) => (question === 'inbound_routing'
    ? new Promise((resolve) => { land = () => resolve({ needs_several_steps: isWork }); }) : Promise.resolve(null)));
  const sent = await submitUserMessage(SERVICE, 'Go through the open projects, compare them and write me a plan.', undefined, 'voice');
  if (!sent.ok) throw new Error(sent.error);
  const task = openTrackerTask({
    title: 'Plan the open projects', createdBy: SERVICE, assignedTo: AGENT,
    origin: { kind: 'model', sourceMessageId: sent.messageId, turn: null, convKey: 'owner' },
  });
  model.script.push({ content: 'I am starting on it now.', during: () => { writeAssignee(task, { agentId: SERVICE }); setTimeout(land, 300); } });

  await runV2Turn(SERVICE);

  expect(db().prepare('SELECT hold_reason AS hold FROM work WHERE id = ?').get(task)).toEqual({ hold });
});
