// The required reply's tool calls run when it wrote no words (a transport that cannot force the reply form answers
// with tools), and the turn still ends: no second required call follows. Words beside them end the turn's work.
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

import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { AGENT, forcedCalls, freshDesk, model, toolsRun } from './helpers/scripted-turn.js';

const read = { id: 'c-1', name: 'file_read', arguments: { path: '/tmp/quotes.txt' } };

beforeEach(() => freshDesk(runMigrations));

describe('a required reply that only calls tools runs them', () => {
  it('silent twice, then the required call reads a file and writes nothing: the read runs, the turn ends', async () => {
    expect((await submitUserMessage(AGENT, 'Which of the three quotes should I take?')).ok).toBe(true);
    model.script.push({}, {}, { toolCalls: [read] });
    await runV2Turn(AGENT);
    expect(forcedCalls()).toBe(1);
    expect(toolsRun).toEqual(['file_read']);
    expect(model.calls, 'one call after the tools ran, then the turn ended').toHaveLength(4);
  });

  it('the required call writes words beside a call: the words are the answer and the call never runs', async () => {
    expect((await submitUserMessage(AGENT, 'Which of the three quotes should I take?')).ok).toBe(true);
    model.script.push({}, {}, { content: 'The second one.', toolCalls: [read] });
    await runV2Turn(AGENT);
    expect(toolsRun).toEqual([]);
    expect(model.calls).toHaveLength(3);
  });
});
