// A promise recorded with no time says in its result that nothing brings the agent back to it, unless a question this turn asked the owner waits.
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

import { db } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { call, openDesk, raise, results, turn, writes } from './helpers/contact-desk.js';

beforeEach(() => {
  openDesk();
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', 'on')").run();
});

const NOTHING = 'It has no time, so nothing brings you back to it:';
const GIVE = `${NOTHING} give it one with \`when\` (same description), or deliver it in this turn.`;
const promise = (more = {}) => call('work_open', { kind: 'commitment', description: 'Tell the contact the total', ...more });
const recorded = (): string => results().flatMap((r) => JSON.parse(r) as Array<{ content: string }>).map((b) => b.content)
  .find((c) => c.startsWith('[OK] Recorded: Tell the contact the total'))!;
const DONE = { content: 'Noted.' };

it('with no time and no question, it says so', async () => {
  writes('first', 'What did that cost?');
  await turn(promise(), DONE);
  expect(recorded().endsWith(`It stays open until you deliver it or drop it. ${GIVE}`)).toBe(true);
});

it('with the owner\'s switch off, where a time wakes nobody, it asks for none', async () => {
  db().prepare("DELETE FROM config WHERE key = 'initiative'").run();
  writes('first', 'What did that cost?');
  await turn(promise(), DONE);
  expect(recorded().endsWith(`${NOTHING} deliver it in this turn.`)).toBe(true);
});

it('with a time, it does not', async () => {
  writes('first', 'What did that cost?');
  await turn(promise({ when: '2031-03-01T09:00' }), DONE);
  expect(recorded()).toContain('It comes back to you at');
  expect(recorded()).not.toContain(NOTHING);
});

it('beside a question this turn asked the owner, it does not', async () => {
  writes('first', 'What did that cost?');
  await turn(raise('Which total?'), promise(), DONE);
  expect(recorded().endsWith('It stays open until you deliver it or drop it.')).toBe(true);
});

it('a question left from an earlier turn does not silence it', async () => {
  writes('first', 'What did that cost?');
  await turn(raise('Which total?'), DONE);
  writes('second', 'And can you tell me when you know?');
  await turn(promise(), DONE);
  expect(recorded()).toContain(GIVE);
});
