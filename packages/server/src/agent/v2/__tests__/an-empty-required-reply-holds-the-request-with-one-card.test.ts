// A request the agent leaves unanswered even when made to answer is held at once, with one card that names who asked,
// what about, and that it was asked once more; no further turn is spent until the person writes again.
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
import { dueOf } from '../owed.js';
import { AGENT, cards, db, forcedCalls, freshDesk } from './helpers/scripted-turn.js';

beforeEach(() => freshDesk(runMigrations));

const request = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask' ORDER BY rowid").get() as { state: string }).state;

describe('an empty required reply holds the request with one card', () => {
  it('made to answer, it writes nothing: held at once, the owner told once, plainly; the next message tries again', async () => {
    expect((await submitUserMessage(AGENT, 'Which of the three quotes should I take?')).ok).toBe(true);
    db().prepare("UPDATE work SET title = 'Pick one of the three quotes' WHERE kind = 'ask'").run();
    await runV2Turn(AGENT);
    expect(forcedCalls()).toBe(1);
    expect(request()).toBe('blocked');
    expect(cards()).toEqual([expect.stringContaining('Desk stopped trying to answer you about "Pick one of the three quotes": '
      + 'it wrote no answer, even when asked once more. It tries again on the next message in that conversation.')]);
    expect(cards()[0]).not.toContain('[');
    expect(dueOf(AGENT), 'no further turn is spent on it').toEqual({ now: false, next: null });
    expect((await submitUserMessage(AGENT, 'Hello?')).ok).toBe(true);
    for (let turn = 0; turn < 3 && dueOf(AGENT).now; turn++) await runV2Turn(AGENT);
    expect(request(), 'served again, and held again').toBe('blocked');
    expect(cards().filter((c) => c.includes('three quotes')), 'no second card about it').toHaveLength(1);
  });
});
