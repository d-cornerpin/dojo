// A correction sent while a job runs reaches the model whole, not only its opening words. Whole turn through `runV2Turn`.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../db/connection.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).connectionMock());
vi.mock('../../../../model.js', async (orig) => (await import('../../../__tests__/helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../../../tools/index.js', async (orig) => (await import('../../../__tests__/helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../../../runtime.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../../../memory/assembler.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../../../memory/embeddings.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../../../logger.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../../../loop.js';
import { runMigrations } from '../../../../../db/migrations.js';
import { submitUserMessage } from '../../../../../gateway/routes/chat.js';
import { AGENT, db, freshDesk, model } from '../../../__tests__/helpers/scripted-turn.js';

beforeEach(() => { freshDesk(runMigrations); });

describe('a correction sent in the middle of a job', () => {
  it('is quoted to the model to its last words', async () => {
    const correction = `Keep the quotes. ${'I would like the cheaper ones listed first. '.repeat(12)}And do not book anything yet.`;
    await submitUserMessage(AGENT, 'Find me three plumbers and book one.');
    model.script.push(
      { toolCalls: [{ id: 'c1', name: 'web_search', arguments: { query: 'plumbers' } }], during: () => { void submitUserMessage(AGENT, correction); } },
      { content: 'Here are three.' },
    );
    await runV2Turn(AGENT);
    const told = (db().prepare("SELECT content FROM messages WHERE role = 'system' AND content LIKE '%also sent%'").get() as { content: string }).content;
    expect(told).toContain('And do not book anything yet."');
  });
});
