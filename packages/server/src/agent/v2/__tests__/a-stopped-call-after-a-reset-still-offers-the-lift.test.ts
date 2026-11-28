// A call the repeat rule stopped is still refused after a session reset, and its refusal puts the lift tool back
// among the session's tools, so the stop stays one the agent can lift. Through the real turn entry (`runV2Turn`).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const callModelSpy = vi.fn();
const toolSpy = vi.fn();

vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-repeat-rule', 'dojo.db'),
  };
});
vi.mock('../../model.js', async () => {
  const actual = await vi.importActual<typeof import('../../model.js')>('../../model.js');
  return { ...actual, callModel: (...a: unknown[]) => callModelSpy(...a), getContextWindow: () => 200000 };
});
vi.mock('../../tools/index.js', async () => {
  const actual = await vi.importActual<typeof import('../../tools/index.js')>('../../tools/index.js');
  const { classifyToolResult } = await vi.importActual<typeof import('../../tool-outcome.js')>('../../tool-outcome.js');
  return {
    ...actual,
    executeTool: async (agentId: string, tc: { id: string; name: string }) => tc.name === 'continue_repeating'
      ? actual.executeTool(agentId, tc as Parameters<typeof actual.executeTool>[1])
      : classifyToolResult({ toolCallId: tc.id, name: tc.name, ...toolSpy(tc) }),
  };
});
vi.mock('../../runtime.js', () => ({
  injectAttachmentBlocks: vi.fn(), enforceModelCapabilities: () => ({ useTools: true }),
  getAgentRuntime: () => ({ handleMessage: async () => undefined }), clearConsumedOneShotFlags: vi.fn(),
}));
vi.mock('../../../memory/assembler.js', () => ({
  assembleContext: async () => ({ systemPrompt: '<system prompt>', messages: [{ role: 'user', content: 'hello' }] }),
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
import { clearSessionLoadedTools } from '../../../tools/tool-docs.js';
import { getSessionLoadedTools } from '../../../tools/tool-session-set.js';

// Fresh agents per case: the rule's window lives in the process, keyed by agent and turn.
let MAIN = '';
let HELPER = '';
let PM = '';
let run = 0;
const STOPPED = 'the engine has stopped';
const NOT_RUN = 'not run';

type Call = { name: string; arguments: Record<string, unknown> };
const search: Call = { name: 'gmail_search', arguments: { query: 'in:inbox older_than:1y' } };
const lift = (reason = 'each batch archives mail the server already moved'): Call => ({ name: 'continue_repeating', arguments: { reason } });

/** One turn: each entry of `passes` is one model response's calls; then a plain reply ends it. */
async function turn(agentId: string, passes: Array<Call | Call[]>): Promise<string[]> {
  expect((await submitUserMessage(agentId, 'Clear out the old mail.')).ok).toBe(true);
  let pass = 0;
  callModelSpy.mockImplementation(async () => {
    const planned = passes[pass++];
    const toolCalls = planned === undefined ? [] : (Array.isArray(planned) ? planned : [planned]).map((c, i) => ({ id: `c-${pass}-${i}`, ...c }));
    // The first pass says its start line, as the start-line hint asks, so no pass is held for it.
    return { content: toolCalls.length ? (pass === 1 ? 'On it.' : '') : 'Done for now.', toolCalls, inputTokens: 1, outputTokens: 1, stopReason: toolCalls.length ? 'tool_use' : 'end_turn' };
  });
  await runV2Turn(agentId);
  return results(agentId);
}

/** Every tool result the agent has received, in order, read from the persisted tool rows. */
function results(agentId: string): string[] {
  const rows = mockDb.current!.prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'tool' ORDER BY rowid").all(agentId) as Array<{ content: string }>;
  return rows.flatMap((r) => (JSON.parse(r.content) as Array<{ content: string }>).map((b) => b.content));
}
const ran = (name: string): number => toolSpy.mock.calls.filter(([tc]) => (tc as Call).name === name).length;
const times = (n: number, c: Call): Call[] => Array.from({ length: n }, () => c);

beforeEach(() => {
  run += 1;
  [MAIN, HELPER, PM] = ['main', 'helper', 'pm'].map((role) => `agent-${role}-${run}`);
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
  db.pragma('foreign_keys = ON');
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  for (const id of [MAIN, HELPER, PM]) {
    db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, ?, 'm', 'idle', '{}', 'sensei')`).run(id, id);
  }
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?), ('pm_agent_id', ?)").run(MAIN, PM);
  callModelSpy.mockReset();
  toolSpy.mockReset();
  toolSpy.mockImplementation(() => ({ content: 'No emails found matching that query.', isError: false }));
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a stopped call after a reset still offers the lift', () => {
  it('the refusal after a reset puts continue_repeating back, and the lift runs the call', async () => {
    expect((await turn(MAIN, times(4, search)))[3]).toContain(STOPPED);
    clearSessionLoadedTools(MAIN);
    expect(getSessionLoadedTools(MAIN).has('continue_repeating')).toBe(false);
    const seen = await turn(MAIN, [search, lift(), search]);
    expect(seen[4]).toContain(NOT_RUN);
    expect(getSessionLoadedTools(MAIN).has('continue_repeating')).toBe(true);
    expect(seen[5]).toMatch(/^Continuing/);
    expect(ran('gmail_search')).toBe(5);
  });
});
