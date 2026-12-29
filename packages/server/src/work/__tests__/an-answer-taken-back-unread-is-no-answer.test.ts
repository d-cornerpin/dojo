// The owner's own words answer what waits on him, but not a message he took back before any turn read it.
import { beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === '+15550100001' }));
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import { AGENT } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { chatRouter } from '../../gateway/routes/chat.js';
import { callOff, OWNER } from '../call-off.js';
import { askIdForMessage } from '../store.js';
import { asked, deliverAll, openDesk, ownerSays, raise, requestState, turn, WAITING, writes, yours } from './helpers/contact-desk.js';

beforeEach(async () => {
  openDesk();
  writes('first', 'Which shed is mine?');
  await turn(raise('Which shed?'), { content: WAITING });
  deliverAll();
});

it('an answer taken back while the agent was busy leaves the question waiting', async () => {
  const id = await ownerSays('The green one.', yours()[0].id);
  expect(asked()).toEqual([]);
  expect((await chatRouter.request(`/${AGENT}/messages/${id}/take-back`, { method: 'POST' })).status).toBe(200);
  expect(asked()).toEqual(['Which shed?']);
  await ownerSays('The blue one.');
  await turn({ content: 'Thanks.' });
  expect(asked()).toEqual([]);
});

it('an answer a turn has read counts, also when that turn is stopped', async () => {
  const id = await ownerSays('The green one.', yours()[0].id);
  await turn({ content: 'Thanks.', during: () => { callOff(askIdForMessage(id), OWNER, 'called off by the owner with Stop'); } });
  expect([requestState(id), asked()]).toEqual(['abandoned', []]);
});
