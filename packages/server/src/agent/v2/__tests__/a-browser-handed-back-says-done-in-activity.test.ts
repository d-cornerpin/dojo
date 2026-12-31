// The owner gives the browser back: its line in Activity says Done, as the Mac's does.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { listActivity } from '../../../services/activity.js';
import { endRequest, waitForOwner } from '../../browser/handoff.js';
import { runV2Turn } from '../loop.js';
import { AGENT, freshDesk, model } from './helpers/scripted-turn.js';

const line = () => listActivity({ filter: 'all', q: '', before: null }).items.find((i) => i.text.includes('enter the code'))!;
beforeEach(async () => {
  freshDesk(runMigrations);
  await submitUserMessage(AGENT, 'Book the ferry for Sunday.');
  model.script.push(
    { toolCalls: [{ id: 'c1', name: 'get_current_time', arguments: {} }], during: () => { waitForOwner({ agentId: AGENT, active: null } as never, 'Enter the code'); } },
    { content: 'Please enter the code in the browser.' },
  );
  await runV2Turn(AGENT);
});

it('a returned browser request shows Done', () => {
  expect([line().asks?.questions, line().doneAt]).toEqual([['Enter the code'], undefined]);
  endRequest(AGENT, 'returned');   // what the page's Return calls
  expect([line().asks, typeof line().doneAt]).toEqual([undefined, 'number']);
});

it('one the closing page ended does not', () => {
  endRequest(AGENT, 'closed');
  expect(line()?.doneAt).toBeUndefined();
});
