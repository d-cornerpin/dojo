// A delivery cue or mood mark with no words behind it says nothing: no chat message, no done request. With [no-reply]
// behind it, it is that choice of silence.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const spoken = vi.hoisted(() => ({ fillers: [] as string[] }));
vi.mock('../../../voice/voice-ws.js', async (orig) => ({ ...(await orig<object>()), pushVoiceFiller: (_agent: string, phrase: string) => { spoken.fillers.push(phrase); return true; } }));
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
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); freshDesk(runMigrations); spoken.fillers.length = 0; });
afterEach(() => { vi.useRealTimers(); });

const CUE = '((deliver: warm, calm))';
async function turn(...script: typeof model.script): Promise<void> {
  expect((await submitUserMessage(AGENT, 'Never tell me about the deals shop again.', undefined, 'voice')).ok).toBe(true);
  model.script.push(...script);
  await runV2Turn(AGENT);
}
const startLine: typeof model.script = [
  { toolCalls: [{ id: 'c1', name: 'vault_search', arguments: { query: 'x' } }], during: () => { vi.setSystemTime(Date.now() + 31_000); } },
  { content: `${CUE}\nUnderstood, never again.`, toolCalls: [{ id: 'c2', name: 'vault_remember', arguments: { content: 'x' } }] },
];
const told = (): string[] => (db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND lane = 'owner' AND content NOT LIKE '[{%' ORDER BY seq")
  .all() as Array<{ content: string }>).map((r) => r.content);
const askState = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;

const MARKS: Array<[string, string]> = [['a delivery cue', CUE], ['a mood mark', '((mood: calm))']];

describe.each(MARKS)('%s', (_name, mark) => {
  it('alone is an empty reply: no message, the request stays owed', async () => {
    await turn({ content: mark });
    expect(told()).toEqual([]);
    expect(askState()).toBe('open');
  });

  it('alone after a start line: the agent is asked, and its answer goes out', async () => {
    await turn(...startLine, { content: mark }, {}, { content: `${CUE}\nThe deals shop is off.` });
    expect(told()).toEqual([`${CUE}\nUnderstood, never again.`, `${CUE}\nThe deals shop is off.`]);
    expect(askState()).toBe('done');
  });

  it('with [no-reply], once asked about the start line, is the choice of silence', async () => {
    await turn(...startLine, { content: '[no-reply]' }, { content: `${mark}\n[no-reply]` });
    expect(told()).toEqual([`${CUE}\nUnderstood, never again.`]);
    expect(askState()).toBe('abandoned');
  });

  it('beside a tool call is no start line and no spoken line: the filler plays, the answer is the one message', async () => {
    const working = (id: string, during?: () => void) => ({ content: mark, toolCalls: [{ id, name: 'vault_search', arguments: { query: id } }], during });
    await turn(working('c1', () => { vi.setSystemTime(Date.now() + 31_000); }), working('c2'), { content: 'The deals shop is off.' });
    expect(spoken.fillers).toHaveLength(1);
    expect(told()).toEqual(['The deals shop is off.']);
  });
});
