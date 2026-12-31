// A message that arrives without a chat is filed at pickup, and the whole turn works in that chat.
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
// The chat a hand-off's answer will return to, as each round of tools is given it.
const handOff = vi.hoisted(() => ({ chats: [] as Array<string | null> }));
vi.mock('../steps/execute/delegation-exit.js', async (orig) => {
  const real = await orig<typeof import('../steps/execute/delegation-exit.js')>();
  return { ...real, runDelegationTurnEnd: (...a: Parameters<typeof real.runDelegationTurnEnd>) => { handOff.chats.push(a[1].triggerConversationId); return real.runDelegationTurnEnd(...a); } };
});

import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';
import { runV2Turn } from '../loop.js';
import { turnContext } from '../../turn-context.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { runMigrations } from '../../../db/migrations.js';

beforeEach(() => freshDesk(runMigrations));

describe('an unfiled message', () => {
  it('has its chat on the request the turn serves, and on what the turn hands to a helper', async () => {
    await submitUserMessage(AGENT, 'When does the north dock open?');
    db().prepare('UPDATE messages SET conversation_id = NULL').run();
    let served: string | null | undefined;
    model.script.push({ toolCalls: [{ id: 't-1', name: 'file_read', arguments: { path: '/tmp/hours.txt' } }] });
    model.script.push({ content: 'At seven.', during: () => { served = turnContext(AGENT)?.root?.conversationId; } });
    await runV2Turn(AGENT);
    const filed = db().prepare("SELECT conversation_id AS c FROM messages WHERE role = 'user'").get() as { c: string | null };
    expect(filed.c).toBeTruthy();
    expect(served).toBe(filed.c);
    expect(handOff.chats).toEqual([filed.c]);
  });
});
