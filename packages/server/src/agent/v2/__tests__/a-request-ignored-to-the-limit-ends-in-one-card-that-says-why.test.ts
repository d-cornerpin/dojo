// A request the agent keeps leaving unanswered, even when made to answer, is served again until the one counter's
// limit, then held with one card that names who asked, what about, and why it stopped; no further turn is spent.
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
import { MAX_ASK_RE_SERVES } from '../../../work/ask-settlement.js';
import { dueOf } from '../owed.js';
import { AGENT, cards, db, forcedCalls, freshDesk } from './helpers/scripted-turn.js';

const request = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;

beforeEach(() => freshDesk(runMigrations));

describe('a request ignored to the limit ends in one card that says why', () => {
  it('each serve is made to answer and writes nothing; the last holds it and tells the owner once, plainly', async () => {
    expect((await submitUserMessage(AGENT, 'Which of the three quotes should I take?')).ok).toBe(true);
    db().prepare("UPDATE work SET title = 'Pick one of the three quotes' WHERE kind = 'ask'").run();
    for (let serve = 1; serve <= MAX_ASK_RE_SERVES + 1; serve++) {
      expect(request(), `serve ${serve} finds it waiting`).toBe('open');
      await runV2Turn(AGENT);
      expect(forcedCalls(), `serve ${serve} was made to answer`).toBe(serve);
    }
    expect(request()).toBe('blocked');
    expect(cards()).toEqual([expect.stringContaining(
      'Desk stopped trying to answer you about "Pick one of the three quotes" after 4 tries: it wrote no answer any of those times.',
    )]);
    expect(cards()[0]).not.toContain('[');
    expect(dueOf(AGENT), 'no further turn is spent on it').toEqual({ now: false, next: null });
  });
});
