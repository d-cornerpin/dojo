// A failed model call has one retry, its request's own: the request is served again and closed by the one answer. Through
// the real runtime, clock, recovery and injury door, with only the model, the tools and the socket scripted.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
const { answer, sent } = vi.hoisted(() => ({
  answer: { of: async (_agentId: string): Promise<{ content?: string; toolCalls?: unknown[] }> => ({}) },
  sent: [] as Array<{ type: string; agentId?: string; error?: string; code?: string }>,
}));
vi.mock('../../model.js', async (orig) => ({
  ...(await orig<object>()), getContextWindow: () => 200000,
  callModel: async (p: { agentId: string }) => {
    const { content = '', toolCalls = [] } = await answer.of(p.agentId);
    return { content, toolCalls, inputTokens: 1, outputTokens: 1, stopReason: toolCalls.length ? 'tool_use' : 'end_turn' };
  },
}));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig<object>()));
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
// A forced pass with nothing to fold: it wins nothing, so the brake goes on, as the real one does.
vi.mock('../../../memory/compaction.js', async (orig) => ({
  ...(await orig<object>()),
  checkAndCompact: async (id: string) => {
    const nothing = { leafCreated: 0, tokensReclaimed: 0 };
    (await import('../../../memory/compaction-brakes.js')).notePassOutcome(id, true, nothing);
    return nothing;
  },
}));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<object>()), sendAlert: vi.fn() }));

import { AGENT, db, freshDesk, toolsRun } from './helpers/scripted-turn.js';
import { runMigrations } from '../../../db/migrations.js';
import { onBroadcast } from '../../../gateway/ws.js';
import { insertMessage, insertEngineEventIfAbsent } from '../../../memory/message-store.js';
import { getAgentRuntime } from '../../runtime.js';
import { AgentError } from '../../errors.js';
import { classifyProviderError } from '../../provider-error.js';
import { DECLARED_PATIENCE_EXCEEDED_CODE } from '../../stream-patience.js';
import { pendingWakeups, activeRuns, recoveryRunStreak, doomedPrefillCompactionSpent } from '../../shared-state.js';

const HELPER = 'helper-1';
let start = 0;
/** When each model call of each agent went out, in seconds from the start. */
const dials: Record<string, number[]> = {};
type Next = { content?: string; toolCalls?: unknown[]; status?: number; says?: string; slow?: true };
function scripted(agentId: string, script: Next[], then: Next = { content: 'Done, I added the line.' }): void {
  const before = answer.of;
  answer.of = async (id) => {
    if (id !== agentId) return before(id);
    (dials[id] ??= []).push(Math.round((Date.now() - start) / 1000));
    const next = script.shift() ?? then;
    if (next.slow) throw new AgentError('model first-chunk timeout: no data from provider for too long (elapsed 10000ms; ~4673 estimated prompt tokens against a declared 10000ms first-chunk patience)', id, { code: DECLARED_PATIENCE_EXCEEDED_CODE });
    if (next.status !== undefined) throw new AgentError(next.says!, id, { code: 'MODEL_CALL_FAILED', provider: classifyProviderError({ status: next.status, message: next.says }) });
    return next;
  };
}
const REFUSED: Next = { status: 400, says: 'This model does not support image input' };
const UNSORTED: Next = { status: 422, says: 'Unprocessable entity: quux' };
const SHELL = (): Next => ({ toolCalls: [{ id: `c${Math.random()}`, name: 'shell', arguments: { command: 'echo line >> orders.txt' } }] });

/** The scripted clock moves on; it stands still while a module is loading, which takes real time. */
async function seconds(n: number): Promise<void> {
  for (let i = 0; i < n * 2; i++) {
    await vi.advanceTimersByTimeAsync(500);
    for (let k = 0; k < 8; k++) await new Promise((r) => setImmediate(r));
    await vi.dynamicImportSettled();
  }
}
/** The database reads the Mac's own clock: an event's due time is past for it when the scripted clock runs behind. */
function hourAgo(): void {
  vi.setSystemTime(Date.now() - 3_600_000);
  start = Date.now();
}
function asks(agentId = AGENT): void {
  db().prepare(`INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES (?, ?, 'dashboard', NULL, 'owner', datetime('now'))`).run(`conv-${agentId}`, agentId);
  insertMessage({ id: `ask-${agentId}`, agentId, role: 'user', content: 'Add one order line', channel: 'dashboard', senderId: 'owner', conversationId: `conv-${agentId}`,
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) });
  void getAgentRuntime().handleMessage(agentId, '');
}
const ask = (agentId = AGENT) => db().prepare("SELECT state FROM work WHERE kind = 'ask' AND root_id = ?").get(`ask-${agentId}`) as { state: string };
const status = (id = AGENT): string => (db().prepare('SELECT status FROM agents WHERE id = ?').get(id) as { status: string }).status;
const wait = (id = AGENT, n = 1): number => dials[id]![n]! - dials[id]![n - 1]!;
const said = (id = AGENT): string[] => (db().prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'assistant' AND content NOT LIKE '[{%' ORDER BY seq").all(id) as Array<{ content: string }>).map((r) => r.content);
const toasts = (id = AGENT): string[] => sent.filter((e) => e.type === 'chat:error' && e.agentId === id).map((e) => e.error!);

onBroadcast((e) => { sent.push(e as (typeof sent)[number]); });
beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare(`INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, 'Yard Desk', 'm', 'idle', '{}', 'ronin'), ('healer', 'Healer', 'm', 'idle', '{}', 'sensei')`).run(HELPER);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'healer'), ('setup_completed', 'true')").run();
  for (const k of Object.keys(dials)) delete dials[k];
  sent.length = 0;
  answer.of = async () => ({ content: 'ok' });
  for (const s of [pendingWakeups, activeRuns, recoveryRunStreak, doomedPrefillCompactionSpent]) s.clear();
  vi.useFakeTimers({ now: Math.ceil(Date.now() / 1000) * 1000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  start = Date.now();
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('one failed call', () => {
  it('that the agent can correct: served again at once, one answer, and nothing more a minute later', async () => {
    scripted(AGENT, [REFUSED]);
    asks();
    await seconds(80);
    expect(dials[AGENT]).toHaveLength(2);
    expect(wait()).toBeLessThan(10);
    expect(said()).toEqual(['Done, I added the line.']);
    expect(ask().state).toBe('done');
  });

  it('that nothing could sort: its command runs once and it is answered once', async () => {
    scripted(AGENT, [UNSORTED, SHELL(), { content: 'Done, I added the line.' }, SHELL()]);
    asks();
    await seconds(150);
    expect(toolsRun).toEqual(['shell']);
    expect(said()).toEqual(['Done, I added the line.']);
    expect(ask().state).toBe('done');
    expect(wait()).toBeGreaterThanOrEqual(55);
  });

  it('on an engine event keeps its immediate retry', async () => {
    hourAgo();
    scripted(AGENT, [REFUSED]);
    insertEngineEventIfAbsent({ id: 'ev-1', agentId: AGENT, content: '[SOURCE: SCHEDULER] [Reminder due] Water the plants', sourceAgentId: null, originIntent: 'scheduler', work: null });
    void getAgentRuntime().handleMessage(AGENT, '');
    await seconds(80);
    expect(dials[AGENT]).toHaveLength(2);
    const ev = db().prepare("SELECT served_by_turn AS served, delivery_attempts AS tries, next_attempt_at AS due FROM messages WHERE id = 'ev-1'").get() as { served: number; tries: number; due: number };
    expect([ev.served, ev.tries]).toEqual([2, 1]);
    expect(ev.due - start - dials[AGENT]![0]! * 1000).toBeLessThan(5_000);
  });

  it('on an engine event after a side effect goes on at once, the event itself not served twice', async () => {
    scripted(AGENT, [SHELL(), REFUSED]);
    insertEngineEventIfAbsent({ id: 'ev-1', agentId: AGENT, content: '[SOURCE: SCHEDULER] [Reminder due] Water the plants', sourceAgentId: null, originIntent: 'scheduler', work: null });
    void getAgentRuntime().handleMessage(AGENT, '');
    await seconds(80);
    expect(dials[AGENT]).toHaveLength(3);
    expect(wait(AGENT, 2)).toBeLessThan(10);
    expect(db().prepare("SELECT COUNT(*) AS n FROM turns WHERE subject_id = 'ev-1'").get()).toEqual({ n: 1 });
  });

  it('on another agent\'s request keeps its immediate retry', async () => {
    scripted(AGENT, [REFUSED]);
    insertMessage({ id: 'peer-1', agentId: AGENT, role: 'user', content: 'Which dock is open?', sourceAgentId: HELPER, a2aThreadId: 'thread-0001', a2aIntent: 'QUESTION' });
    void getAgentRuntime().handleMessage(AGENT, '');
    await seconds(10);
    expect(dials[AGENT]!.length).toBeGreaterThanOrEqual(2);
    expect(wait()).toBeLessThan(10);
  });
});

describe('a lasting fault', () => {
  it('is tried on the request\'s own waits, never paused; the Healer and the main agent hear of it once', async () => {
    scripted(HELPER, [], UNSORTED);
    asks(HELPER);
    await seconds(500);
    expect(dials[HELPER]!.map((s) => Math.round(s / 60))).toEqual([0, 1, 3, 7]);
    expect(status(HELPER)).toBe('idle');
    const alerts = db().prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = 'healer' AND content LIKE '%[INJURY ALERT]%'").get() as { n: number };
    const notices = db().prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND content LIKE '%Yard Desk got injured%'").get(AGENT) as { n: number };
    expect([alerts.n, notices.n]).toEqual([1, 1]);
    expect(toasts(HELPER).join(' ')).not.toContain('Healer is looking into it');

    await seconds(1500);
    expect(dials[HELPER]!.map((s) => Math.round(s / 60))).toEqual([0, 1, 3, 7, 15, 31]);
    expect(ask(HELPER).state).toBe('blocked');
    const gaveUp = db().prepare("SELECT COUNT(*) AS n FROM messages WHERE role = 'system' AND content LIKE '%stopped trying%'").get() as { n: number };
    expect(gaveUp.n).toBe(1);
  });

  it('of no known kind waits the same way; no line calls it silence, and the last one promises no further try', async () => {
    scripted(HELPER, [], { status: 0, says: 'something odd happened in the model call' });
    asks(HELPER);
    await seconds(2000);
    expect(dials[HELPER]!.map((s) => Math.round(s / 60))).toEqual([0, 1, 3, 7, 15, 31]);
    const { line } = db().prepare("SELECT content AS line FROM messages WHERE role = 'system' AND content LIKE '%stopped trying%'").get() as { line: string };
    expect(line).toContain('was cut short or failed each time');
    const failed = toasts(HELPER).filter((t) => t.startsWith('Agent hit an error.'));
    expect(failed).toHaveLength(6);
    expect(failed.slice(0, 5).every((t) => t.includes('tried again by itself'))).toBe(true);
    expect(failed[5]).not.toContain('by itself');
  });
});

describe('a model that is only slow to start', () => {
  const lines = (): string[] => (db().prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'system' ORDER BY seq").all(AGENT) as Array<{ content: string }>).map((r) => r.content);

  it('is tried again after a minute, and nobody is told of a size', async () => {
    scripted(AGENT, [{ slow: true }]);
    asks();
    await seconds(80);
    expect(dials[AGENT]).toHaveLength(2);
    expect(wait()).toBeGreaterThanOrEqual(55);
    expect(wait()).toBeLessThan(75);
    expect(lines().join(' ')).not.toMatch(/size|trim/);
    expect(ask().state).toBe('done');
  });

  it('twice: the last line comes on the second failure and blames no size', async () => {
    scripted(AGENT, [], { slow: true });
    asks();
    await seconds(200);
    expect(dials[AGENT]).toHaveLength(2);
    expect(lines().at(-1)).toContain('did not answer in time');
    expect(lines().join(' ')).not.toMatch(/size|trim|context/);
  });
});
