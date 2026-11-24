// The owner writes again after the turn picked up its work: no call of the turn saw the message, so the
// turn's reply does not close it, and the next turn answers it. Through the real turn entry (`runV2Turn`)
// with a scripted provider.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const callModelSpy = vi.fn();

vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-same-second', 'dojo.db'),
  };
});
vi.mock('../../model.js', async () => {
  const actual = await vi.importActual<typeof import('../../model.js')>('../../model.js');
  return { ...actual, callModel: (...a: unknown[]) => callModelSpy(...a), getContextWindow: () => 200000 };
});
vi.mock('../../runtime.js', () => ({
  injectAttachmentBlocks: vi.fn(), enforceModelCapabilities: () => ({ useTools: true }),
  getAgentRuntime: () => ({ handleMessage: async () => undefined }), clearConsumedOneShotFlags: vi.fn(),
}));
vi.mock('../../../memory/assembler.js', () => ({
  assembleContext: async () => ({ systemPrompt: '<system prompt>', messages: [{ role: 'user', content: 'hello' }] }),
}));
vi.mock('../../../memory/compaction.js', async () => ({
  ...(await vi.importActual<typeof import('../../../memory/compaction.js')>('../../../memory/compaction.js')),
  checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }),
}));
vi.mock('../../../costs/tracker.js', async () => ({ ...(await vi.importActual<typeof import('../../../costs/tracker.js')>('../../../costs/tracker.js')), recordCost: vi.fn() }));
vi.mock('../../../memory/embeddings.js', () => ({
  queueEmbedding: vi.fn(), generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  storeEmbedding: async () => { /* not exercised */ }, refreshEmbedding: () => { /* not exercised */ },
}));
vi.mock('../../../router/scorer.js', () => ({ scoreQuery: () => ({ tier: 'standard', scores: [], rawScore: 0, confidence: 0.5, latencyMs: 0 }) }));
vi.mock('../../../router/selector.js', () => ({ selectModel: vi.fn(), logRouterDecision: vi.fn(), getSystemModel: () => null }));
vi.mock('../../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  setLogLevel: vi.fn(), setLogBroadcast: vi.fn(), readLogEntries: () => [],
}));
import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { getRecentMessages, newestMessageSeq } from '../../../memory/store.js';
import { insertMessage } from '../../../memory/message-store.js';

const AGENT = 'agent-desk';
const FIRST = 'Ten kite-flying tips, please.';
const SECOND = 'End that helper and give the job to another one.';

const ask = (content: string): { state: string; served: number | null } => mockDb.current!.prepare(
  `SELECT w.state, m.served_by_turn AS served FROM work w JOIN messages m ON m.id = w.root_id
    WHERE w.kind = 'ask' AND m.agent_id = ? AND m.content = ?`).get(AGENT, content) as { state: string; served: number | null };

/** One call that writes `reply` (riding a tool call when `tool`); `during` runs inside the call, after its view
 *  was built. Every later call of the turn writes nothing. */
function oneCall(reply: string, during?: () => Promise<unknown>, tool = false): void {
  callModelSpy.mockImplementationOnce(async () => {
    await during?.();
    const toolCalls = tool ? [{ id: 'tc-1', name: 'file_read', arguments: { path: '/tips.txt' } }] : [];
    return { content: reply, toolCalls, inputTokens: 1, outputTokens: 1, stopReason: tool ? 'tool_use' : 'end_turn' };
  });
}

beforeEach(() => {
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
  db.pragma('foreign_keys = ON');
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, 'Desk', 'm', 'idle', '{}', 'sensei')`).run(AGENT);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(AGENT);
  callModelSpy.mockReset();
  callModelSpy.mockImplementation(async () => ({ content: '', toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' }));
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a message written after the turn picked up gets its own turn', () => {
  it('a second message in the same second as the build is not closed by the reply and is answered next', async () => {
    await runV2Turn(AGENT);   // loads the turn's modules, so the timed turn below fits inside one second
    while (Date.now() % 1000 > 50) await new Promise((r) => setTimeout(r, 5));
    expect((await submitUserMessage(AGENT, FIRST)).ok).toBe(true);
    oneCall('Here are ten kite-flying tips.', () => submitUserMessage(AGENT, SECOND));
    await runV2Turn(AGENT);
    expect(ask(FIRST).state).toBe('done');
    expect(ask(SECOND), 'no call of that turn saw it').toEqual({ state: 'open', served: null });

    oneCall('I ended the helper and handed the job to a new one.');
    await runV2Turn(AGENT);
    expect(ask(SECOND).state).toBe('done');
  });

  it('a second message stored between two calls of one turn is not closed by its reply and is answered next', async () => {
    expect((await submitUserMessage(AGENT, FIRST)).ok).toBe(true);
    oneCall('Here are ten kite-flying tips.', () => submitUserMessage(AGENT, SECOND), true);   // the turn builds and calls again
    await runV2Turn(AGENT);
    expect(callModelSpy.mock.calls.length).toBeGreaterThan(1);
    expect(ask(FIRST).state).toBe('done');
    expect(ask(SECOND), 'the later build does not show it').toEqual({ state: 'open', served: null });

    oneCall('I ended the helper and handed the job to a new one.');
    await runV2Turn(AGENT);
    expect(ask(SECOND).state).toBe('done');
  });

  it('a message stored during the final reply call costs that turn no further call and is answered next', async () => {
    expect((await submitUserMessage(AGENT, FIRST)).ok).toBe(true);
    oneCall('Here are ten kite-flying tips.', () => submitUserMessage(AGENT, SECOND));
    await runV2Turn(AGENT);
    expect(callModelSpy.mock.calls.length, 'the reply was final, so no steer round follows').toBe(1);
    expect(ask(SECOND)).toEqual({ state: 'open', served: null });

    oneCall('I ended the helper and handed the job to a new one.');
    await runV2Turn(AGENT);
    expect(ask(SECOND).state).toBe('done');
  });

  it('the view hides a person row stored after pick-up and keeps a later assistant row', async () => {
    expect((await submitUserMessage(AGENT, FIRST)).ok).toBe(true);
    const pickupSeq = newestMessageSeq(AGENT)!;
    expect((await submitUserMessage(AGENT, SECOND)).ok).toBe(true);
    insertMessage({ agentId: AGENT, role: 'assistant', content: 'Working on the tips.' });
    const view = getRecentMessages(AGENT, 50, pickupSeq).map((m) => m.content);
    expect(view).toContain(FIRST);
    expect(view).not.toContain(SECOND);
    expect(view).toContain('Working on the tips.');
  });
});
