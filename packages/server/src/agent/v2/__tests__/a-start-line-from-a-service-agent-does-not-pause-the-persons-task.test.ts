// A person gives work to the project manager, the Healer or the Dreamer and the turn only says that it is starting:
// the task of that request goes on, it does not wait for a reply. A turn that was no work pauses it as before.
import { describe, it, expect, beforeEach, vi } from 'vitest';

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

/** The hold on the request's task, given back to the agent by its helper, after a turn that wrote one line and called no tool. */
async function holdAfterStartLine(role: string, isWork: boolean): Promise<string | null> {
  setPlatformConfig(role, SERVICE);
  installJudgment(async (question) => (question === 'inbound_routing' ? { needs_several_steps: isWork } : null));
  const sent = await submitUserMessage(SERVICE, 'Go through the open projects, compare them and write me a plan.');
  if (!sent.ok) throw new Error(sent.error);
  const task = openTrackerTask({
    title: 'Plan the open projects', createdBy: SERVICE, assignedTo: AGENT,
    origin: { kind: 'model', sourceMessageId: sent.messageId, turn: null, convKey: 'owner' },
  });
  model.script.push({ content: 'I am starting on it now.', during: () => { writeAssignee(task, { agentId: SERVICE }); } });

  await runV2Turn(SERVICE);

  expect(db().prepare('SELECT answered FROM turns WHERE agent_id = ?').get(SERVICE)).toEqual({ answered: 1 });
  return (db().prepare('SELECT hold_reason FROM work WHERE id = ?').get(task) as { hold_reason: string | null }).hold_reason;
}

beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare(`INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'Service', 'm', 'idle', '{}')`).run(SERVICE);
});

describe.each(['pm_agent_id', 'healer_agent_id', 'dreamer_agent_id'])('a person\'s work at the agent named by %s', (role) => {
  it('is not paused by a turn that only says it is starting', async () => {
    expect(await holdAfterStartLine(role, true)).toBeNull();
  });

  it('is paused when the message was not judged to be work', async () => {
    expect(await holdAfterStartLine(role, false)).toBe(REPLY_HOLD_REASON);
  });
});
