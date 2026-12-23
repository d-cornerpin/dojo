// A turn that said only its start line and then ends silent is asked once, with that line quoted, whether something is
// still owed. Silence then closes the request; an answer is sent. Without the question, silence never closes it.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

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
import { AGENT, cards, db, forcedCalls, freshDesk, model } from './helpers/scripted-turn.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); freshDesk(runMigrations); });
afterEach(() => { vi.useRealTimers(); });

const call = (name: string, args: Record<string, unknown> = {}) => ({ id: `c-${name}`, name, arguments: args });
/** What the owner was told: the agent's plain lines. */
const told = (): string[] => (db().prepare(
  "SELECT content FROM messages WHERE role = 'assistant' AND lane = 'owner' AND content NOT LIKE '[{%' ORDER BY seq",
).all() as Array<{ content: string }>).map((r) => r.content);
const asked = (line: string): number => (db().prepare(
  "SELECT count(*) AS n FROM messages WHERE role = 'system' AND content LIKE '[Engine:%' AND instr(content, ?) > 0",
).get(`"${line}"`) as { n: number }).n;
const askState = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;

/** The first call outlasts the 30 seconds, so the engine asks for a start line; `line` is it, then the turn ends silent. */
async function turn(message: string, line: string, then: Array<{ content?: string; toolCalls?: ReturnType<typeof call>[] }>): Promise<void> {
  expect((await submitUserMessage(AGENT, message)).ok).toBe(true);
  model.script.push(
    { toolCalls: [call('vault_search', { query: 'x' })], during: () => { vi.setSystemTime(Date.now() + 31_000); } },
    { content: line, toolCalls: [call('vault_remember', { content: 'x' })] },
    { content: '[no-reply]' }, ...then,
  );
  await runV2Turn(AGENT);
}

describe('one instruction, one reply', () => {
  it.each(['[no-reply]', '[Dec 23, 2026, 10:00 AM] [no-reply]'])('%s, once the agent is told what the owner has, closes the request with the one line', async (silence) => {
    await turn('Never tell me about the deals shop again.', 'Understood, never again.', [{ content: silence }]);
    expect(told()).toEqual(['Understood, never again.']);
    expect(asked('Understood, never again.')).toBe(1);
    expect(askState()).toBe('abandoned');
    expect(cards()).toEqual([]);
    expect(model.calls).toHaveLength(4);
    // The question may be answered with silence, so no reply is required of the model.
    expect(forcedCalls()).toBe(0);
  });

  it('a question with only "On it." said still gets its answer, in the same turn', async () => {
    await turn('Which of the three quotes should I take?', 'On it.', [{ content: 'Take the second one.' }]);
    expect(told()).toEqual(['On it.', 'Take the second one.']);
    expect(askState()).toBe('done');
  });

  it('an answer written beside a tool call after that is the answer, never dropped for the start line', async () => {
    await turn('Which of the three quotes should I take?', 'On it.', [
      { content: 'Take the second one.', toolCalls: [call('work_update')] }, { content: '[no-reply]' }]);
    expect(told()).toEqual(['On it.', 'Take the second one.']);
    expect(askState()).toBe('done');
  });

  it('words written after that and held by a reply check, then silence: the request is served again', async () => {
    await turn('Which of the three quotes should I take?', 'On it.', [
      { content: 'Do you want the cheap one, the quick one, or the long warranty?' }, { content: '[no-reply]' }]);
    expect(told()).toEqual(['On it.']);
    expect(askState()).toBe('open');
  });

  it.each([
    ['then silence: the request is served again', '[no-reply]', ['On it.'], 'open'],
    ['then the answer: it is sent', 'Take the second one.', ['On it.', 'Take the second one.'], 'done'],
  ])('the start line written again answers nothing, %s', async (_name, next, said, state) => {
    await turn('Which of the three quotes should I take?', 'On it.', [{ content: 'On it.' }, { content: next }]);
    expect(told()).toEqual(said);
    expect(askState()).toBe(state);
  });

  it('a call that comes back empty is not a choice of silence: the request is served again', async () => {
    await turn('Which of the three quotes should I take?', 'On it.', [{}]);
    expect(askState()).toBe('open');
    expect(cards()).toEqual([]);
  });

  it('a start line still on its way to the person is not one they have: the request is served again', async () => {
    const waiting = (): void => { db().prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, outcome, created_at, updated_at)
      SELECT 'd-line', agent_id, turn_number, 'engine-ack', 'imessage', 'pending', datetime('now'), datetime('now') FROM messages WHERE origin_intent = 'engine_start_ack'`).run(); };
    expect((await submitUserMessage(AGENT, 'Which of the three quotes should I take?')).ok).toBe(true);
    model.script.push(
      { toolCalls: [call('vault_search', { query: 'x' })], during: () => { vi.setSystemTime(Date.now() + 31_000); } },
      { content: 'On it.', toolCalls: [call('vault_remember', { content: 'x' })] },
      { content: '[no-reply]', during: waiting },
    );
    await runV2Turn(AGENT);
    expect(asked('On it.')).toBe(0);
    expect(askState()).toBe('open');
  });

  it.each([['nothing said', []], ['the line said again beside a tool call', [{ content: 'Understood, never again.', toolCalls: [call('work_update')] }]]])(
    'a turn cut after its start line, then %s: the turn that serves the request again asks with that line, not for a second one', async (_name, first) => {
    expect((await submitUserMessage(AGENT, 'Never tell me about the deals shop again.')).ok).toBe(true);
    model.script.push(
      { toolCalls: [call('vault_search', { query: 'x' })], during: () => { vi.setSystemTime(Date.now() + 31_000); } },
      { content: 'Understood, never again.', toolCalls: [call('vault_remember', { content: 'x' })] },
      { during: () => { throw Object.assign(new Error('400 bad request'), { status: 400 }); } },
    );
    await runV2Turn(AGENT).catch(() => undefined);
    expect(askState()).toBe('open');
    vi.setSystemTime(Date.now() + 3_600_000);
    model.script.length = 0;
    model.script.push(...first, { content: '[no-reply]' }, { content: '[no-reply]' });
    await runV2Turn(AGENT);
    expect(asked('Understood, never again.')).toBe(1);
    expect(told()).toEqual(['Understood, never again.']);
    expect(askState()).toBe('abandoned');
  });
});
