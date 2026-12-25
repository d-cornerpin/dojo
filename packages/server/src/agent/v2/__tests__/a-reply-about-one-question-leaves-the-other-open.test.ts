// Two questions waiting when the turn picks them up, and a reply about one: the other stays owed.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => {
  const real = await orig<typeof import('../../tools/index.js')>();
  const scripted = (await import('./helpers/scripted-turn.js')).toolsMock(real);
  // The tracker's tools are the real ones, so a job is left over; every other tool only answers.
  return { ...scripted, executeTool: (...a: Parameters<typeof real.executeTool>) =>
    (a[1].name.startsWith('work_') ? real.executeTool(...a) : scripted.executeTool(a[0], a[1])) };
});
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';
import { runV2Turn } from '../loop.js';
import { serveLater } from '../serve-later.js';
import { installJudgment } from '../../decision-hooks.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { runMigrations } from '../../../db/migrations.js';

const states = (): string[] => (db().prepare("SELECT state FROM work WHERE agent_id = ? AND kind = 'ask' ORDER BY rowid").all(AGENT) as Array<{ state: string }>).map((r) => r.state);
async function twoQuestionsOneReply(answered: boolean | undefined): Promise<void> {
  installJudgment(async (question) => (question === 'ask_coverage' && answered !== undefined ? { answered } : null));
  await submitUserMessage(AGENT, 'When does the north dock open?');
  await submitUserMessage(AGENT, 'And who has the key to the shed?');
  model.script.push({ content: 'The north dock opens at seven.' });
  await runV2Turn(AGENT);
}

beforeEach(() => freshDesk(runMigrations));

describe('one reply and two waiting questions', () => {
  it('a question the reply leaves out stays open', async () => {
    await twoQuestionsOneReply(false);
    expect(states()).toEqual(['done', 'open']);
  });

  it('a reply that answers both closes both, and so does no verdict', async () => {
    await twoQuestionsOneReply(true);
    expect(states()).toEqual(['done', 'done']);
    freshDesk(runMigrations);
    await twoQuestionsOneReply(undefined);
    expect(states()).toEqual(['done', 'done']);
  });

  it('a job turn serves no request, so the one waiting question is asked about too', async () => {
    installJudgment(async (question) => (question === 'ask_coverage' ? { answered: false } : null));
    const step = (name: string, args: Record<string, unknown>) => ({ id: `c-${name}`, name, arguments: args });
    await submitUserMessage(AGENT, 'Sort the photos.');
    model.script.push({ toolCalls: [step('work_open', { kind: 'task', title: 'Sort the photos', goal: 'sorted by year' })] },
      { toolCalls: [step('web_search', { query: 'photos' })], during: () => { void submitUserMessage(AGENT, 'When does the north dock open?'); } });
    await runV2Turn(AGENT);
    const question = db().prepare("SELECT w.id FROM work w JOIN messages m ON w.root_id = m.id WHERE m.content = 'When does the north dock open?'").get() as { id: string };
    serveLater({ kind: 'ask', id: question.id }, Date.now() + 3_600_000, 'not due yet');
    db().prepare("UPDATE agents SET status = 'idle'").run();
    model.script.push({ content: 'The photos are sorted.' });
    await runV2Turn(AGENT);
    expect(db().prepare('SELECT state FROM work WHERE id = ?').get(question.id)).toEqual({ state: 'open' });
  });
});
