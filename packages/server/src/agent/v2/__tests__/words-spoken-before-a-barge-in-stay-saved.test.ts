// A person speaks over a spoken answer: the words so far stay in the chat and the agent's history, the turn ends as a
// preempt and the request stays open. A typed turn's half bubble is still taken back.
import { describe, it, expect, beforeEach, vi } from 'vitest';
const frames = vi.hoisted(() => [] as Array<{ type: string; messageId?: string; message?: { id: string; content: string } }>);
vi.mock('../../../gateway/ws.js', async (orig) => ({ ...(await orig<object>()), broadcast: (e: never) => { frames.push(e); } }));
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => ({
  ...(await orig<object>()), getContextWindow: () => 200000,
  // The words stream, then the barge-in cuts the call: it is raised, never handed back as a whole answer.
  callModel: async (p: { agentId: string; onChunk?: (chunk: string) => void }) => {
    p.onChunk?.(HEARD);
    (await import('../../shared-state.js')).preemptedAgents.add(p.agentId);
    throw new Error('Request was aborted.');
  },
}));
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
import { AGENT, db, freshDesk } from './helpers/scripted-turn.js';

const HEARD = 'You have three meetings today: the dentist at nine, the school at';

beforeEach(() => { freshDesk(runMigrations); frames.length = 0; });

async function cutTurn(source?: 'voice'): Promise<void> {
  expect((await submitUserMessage(AGENT, 'What is on today?', undefined, source)).ok).toBe(true);
  await runV2Turn(AGENT);
}
const saved = () => db().prepare("SELECT id, content FROM messages WHERE role = 'assistant' AND lane = 'owner'").all() as Array<{ id: string; content: string }>;
const ending = () => db().prepare('SELECT exit_reason, answered FROM turns ORDER BY turn_number DESC LIMIT 1').get();
const askState = () => db().prepare("SELECT state FROM work WHERE kind = 'ask'").pluck().get();
const retracted = () => frames.filter((f) => f.type === 'chat:retract').length;

describe('an answer cut by a barge-in', () => {
  it('spoken: the words stay in the chat and the history, and the request stays open', async () => {
    await cutTurn('voice');
    expect(saved().map((r) => r.content)).toEqual([HEARD]);
    const bubble = frames.find((f) => f.type === 'chat:chunk')?.messageId;
    expect(saved()[0].id).toBe(bubble);
    expect(frames.filter((f) => f.type === 'chat:message' && f.message?.id === bubble).map((f) => f.message?.content)).toEqual([HEARD]);
    expect(retracted()).toBe(0);
    expect(ending()).toEqual({ exit_reason: 'preempt', answered: 0 });
    expect(askState()).toBe('open');
  });

  it('typed: nothing was heard, so the half bubble is taken back', async () => {
    await cutTurn();
    expect(saved()).toEqual([]);
    expect(retracted()).toBe(1);
    expect(ending()).toEqual({ exit_reason: 'preempt', answered: 0 });
    expect(askState()).toBe('open');
  });
});
