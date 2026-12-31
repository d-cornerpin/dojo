// The same note to the owner written twice in one turn stands in their chat once; when either writing asks for
// an answer, one question stands in Activity.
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
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import { runV2Turn } from '../../agent/v2/loop.js';
import { endTurnContext, openTurnContext } from '../../agent/turn-context.js';
import { postOnDashboard } from '../../services/raise/raises.js';
import { runMigrations } from '../../db/migrations.js';
import { AGENT, db, freshDesk, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';

beforeEach(() => { freshDesk(runMigrations); });
const NOTE = 'The invoice needs your signature.';
const raise = (id: string, needs_reply: boolean) => ({ id, name: 'raise', arguments: { topic: NOTE, why: 'It waits', decision: 'tell', channel: 'dashboard', message: NOTE, needs_reply } });
const posted = () => db().prepare('SELECT COUNT(*) FROM messages WHERE content = ?').pluck().get(NOTE);

const contactAsks = () => {
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('yard', 'Yard Desk', 'm', 'idle', '{}', 'ronin')").run();
  db().prepare(`INSERT INTO messages (id, agent_id, lane, role, content, source_agent_id, a2a_thread_id, a2a_intent, a2a_requires_response, authorized)
    VALUES ('a2a-1', ?, 'a2a', 'user', '[A2A:QUESTION thread:thread-0001 from:Yard Desk] what was the total?', 'yard', 'thread-0001', 'QUESTION', 1, 1)`).run(AGENT);
};

it.each([[[false, false], 0], [[true, true], 1], [[false, true], 1]])('needs_reply %j: one note in their chat, %i questions', async ([first, second], questions) => {
  contactAsks();
  model.script.push({ toolCalls: [raise('c1', first), raise('c2', second)] }, { content: 'Noted.' });
  await runV2Turn(AGENT);
  expect(posted()).toBe(1);
  expect(db().prepare("SELECT COUNT(*) FROM work WHERE title = ? AND state = 'open'").pluck().get(NOTE)).toBe(questions);
});

it('other words in the same turn, and the same words in a later one, are posts of their own', async () => {
  contactAsks();
  const other = { ...raise('c2', false), arguments: { ...raise('c2', false).arguments, message: 'The contract needs your signature.' } };
  model.script.push({ toolCalls: [raise('c1', false), other] }, { content: 'Noted.' });
  await runV2Turn(AGENT);
  expect([posted(), db().prepare("SELECT COUNT(*) FROM messages WHERE content = 'The contract needs your signature.'").pluck().get()]).toEqual([1, 1]);
  openTurnContext(AGENT, 900);
  postOnDashboard(AGENT, NOTE);
  endTurnContext(AGENT);
  expect(posted()).toBe(2);
});
