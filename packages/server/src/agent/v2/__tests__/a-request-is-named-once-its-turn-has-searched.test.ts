// The title of a request waits while its turn searches and picks a model, and may start before that turn
// ends. Whole turn through `runV2Turn`.
import { beforeEach, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ named: false, atSearch: null as boolean | null, atAnswer: null as boolean | null }));
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => {
  const real = (await import('./helpers/scripted-turn.js')).assemblerMock();
  return { ...real, assembleContext: async (...a: never[]) => {
    await new Promise((r) => setTimeout(r, 20)); seen.atSearch ??= seen.named;
    return (real.assembleContext as (...x: never[]) => unknown)(...a);
  } };
});
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { afterRecall } from '../../../work/title-order.js';
import { AGENT, freshDesk, model } from './helpers/scripted-turn.js';

beforeEach(() => { freshDesk(runMigrations); });

it('waits for the search and is free before the turn ends', async () => {
  await submitUserMessage(AGENT, 'Find me three plumbers.');
  model.script.push(
    { toolCalls: [{ id: 'c1', name: 'web_search', arguments: { query: 'plumbers' } }] },
    { content: 'Here are three.', during: () => { seen.atAnswer = seen.named; } },
  );
  const turn = runV2Turn(AGENT);
  void afterRecall(AGENT).then(() => { seen.named = true; });
  await turn;
  expect(seen).toEqual({ named: true, atSearch: false, atAnswer: true });
});
