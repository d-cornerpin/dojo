// A task call given the id of the agent's own question to the owner says that it is one, and whether it still waits for him.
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
import { db } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { asked, call, deliverAll, openDesk, OWNER_PHONE, ownerSays, raise, results, turn, WAITING, writes } from './helpers/contact-desk.js';

const ASK = 'Which shed?';
const questionId = () => db().prepare("SELECT id FROM work WHERE root_kind = 'owner'").pluck().get() as string;
const close = (id: string) => call('work_validate', { action: 'decide', task_id: id, verdict: 'cancel', reason: 'The owner answered it.' });
beforeEach(async () => {
  openDesk();
  writes('first', 'Which shed is mine?');
  await turn(raise(ASK), { content: WAITING });
  deliverAll();
});

it.each([['its id', questionId], ['its id without the prefix', () => questionId().slice('owner:'.length)], ['its words', () => ASK]])('in the turn of his answer it is answered, named by %s', async (_, named) => {
  await ownerSays('The green one.');
  await turn(close(named()), { content: 'Noted.' });
  expect(results().at(-1)).toMatch(/a question you asked the owner.*The owner has written since.*ends by itself when your turn ends.*nothing is left to close/);
  expect(results().at(-1)).not.toContain('not found');
});

it('in a later turn it has ended', async () => {
  await ownerSays('The green one.');
  await turn({ content: 'Noted.' });
  await ownerSays('Thanks.');
  await turn(close(questionId()), { content: 'Welcome.' });
  expect(results().at(-1)).toMatch(/a question you asked the owner.*It has ended.*nothing is left to close/);
});

it('before he has written there it still waits', async () => {
  writes('elsewhere', 'What is the weather?', OWNER_PHONE);
  await turn(close(questionId()), { content: 'Sunny.' });
  expect(results().at(-1)).toMatch(/a question you asked the owner.*It still waits for the owner/);
  expect(asked()).toEqual([ASK]);
});
