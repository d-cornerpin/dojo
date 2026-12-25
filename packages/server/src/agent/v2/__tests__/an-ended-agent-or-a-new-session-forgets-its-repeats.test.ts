// The repeat rule's window is let go when the agent ends or starts a new session: nothing earlier is counted.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => {
  const real = await orig<typeof import('../../tools/index.js')>();
  const scripted = (await import('./helpers/scripted-turn.js')).toolsMock(real);
  return { ...scripted, executeTool: (...a: Parameters<typeof real.executeTool>) =>
    (a[1].name === 'complete_task' ? real.executeTool(...a) : scripted.executeTool(a[0], a[1])) };
});
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { AGENT, db, freshDesk, model, toolsRun } from './helpers/scripted-turn.js';
import { freshResults, noteRepeatResult, repeatStopRefusal } from '../repeat-rule.js';
import { runV2Turn } from '../loop.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { forgetSessionScratch } from '../../session-forget.js';
import { turnContext, type TurnContext } from '../../turn-context.js';
import { runMigrations } from '../../../db/migrations.js';

const turn = { turnNumber: 3 } as TurnContext;
const stopped = (): boolean => repeatStopRefusal(AGENT, turn, 'file_read', { path: 'a' }) !== null;
const fourTimes = (): void => { for (let i = 0; i < 4; i++) noteRepeatResult(AGENT, turn, 'file_read', { path: 'a' }, 'same', true); };

beforeEach(() => freshDesk(runMigrations));

describe('the repeat window', () => {
  it('goes with a new session', async () => {
    fourTimes();
    expect(stopped()).toBe(true);
    await forgetSessionScratch(AGENT);
    expect(stopped()).toBe(false);
  });

  it('goes when a helper ends itself with complete_task, the calls that follow in that turn included', async () => {
    db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('someone-else', 'Maker', 'm', 'idle', '{}', 'sensei')").run();
    db().prepare("UPDATE agents SET classification = 'apprentice', parent_agent = 'someone-else' WHERE id = ?").run(AGENT);
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'someone-else')").run();
    await submitUserMessage(AGENT, 'Read the note and stop.');
    let run: TurnContext | undefined;
    model.script.push({ toolCalls: [
      { id: 'c-1', name: 'complete_task', arguments: { status: 'blocked', summary: 'The note is missing.' } },
      { id: 'c-2', name: 'web_search', arguments: { query: 'the note' } },
    ], during: () => { run = turnContext(AGENT); } });
    await runV2Turn(AGENT);
    expect(db().prepare('SELECT status FROM agents WHERE id = ?').get(AGENT)).toEqual({ status: 'terminated' });
    expect(toolsRun).toEqual(['web_search']);
    expect(freshResults(AGENT, run)).toBe(0);
  });
});
