// A result that carries outside text, or one too long to show whole, is stopped like any other: the fence's fresh
// code and the view's own call id never made it a new result. Through the real turn entry (`runV2Turn`).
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
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-repeat-outside-or-long', 'dojo.db'),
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
    // A stand-in result is admitted as the real executor admits one: a long one becomes its view and is kept whole.
    executeTool: async (agentId: string, tc: { id: string; name: string }) => {
      if (tc.name === 'tool_result_read') return actual.executeTool(agentId, tc as Parameters<typeof actual.executeTool>[1]);
      const out = toolSpy(tc) as { content: string; isError: boolean };
      return classifyToolResult({ toolCallId: tc.id, name: tc.name, isError: out.isError, ...actual.admitToolResult(tc.name, tc.id, out.content, out.isError) });
    },
  };
});
vi.mock('../../runtime.js', () => ({
  injectAttachmentBlocks: vi.fn(), enforceModelCapabilities: () => undefined,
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
  setLogBroadcast: vi.fn(), readLogEntries: () => [],
}));
import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { fenceExternal } from '../../../tools/external-content.js';

// A fresh agent per case: the rule's window lives in the process, keyed by agent and turn.
let MAIN = '';
let run = 0;
let calls = 0;
const POINTER = 'the same result as your identical call';
const STOPPED = 'the engine has stopped';
const NOT_RUN = 'not run';

type Call = { name: string; arguments: Record<string, unknown> };
const read: Call = { name: 'file_read', arguments: { path: '/tmp/notes.md' } };
const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}: the notes of the garden club meeting`).join('\n');
const NOTES = lines(45);   // about 2,000 characters
const SITE = 'the garden club site';

/** One turn: each entry of `passes` is one model response with one call (ids call-1, call-2, ... over the whole
 *  case); then a plain reply ends it. Returns every tool result the agent has received so far, in order. */
async function turn(passes: Call[]): Promise<string[]> {
  expect((await submitUserMessage(MAIN, 'What do the notes say?')).ok).toBe(true);
  let pass = 0;
  callModelSpy.mockImplementation(async () => {
    const planned = passes[pass++];
    const toolCalls = planned === undefined ? [] : [{ id: `call-${++calls}`, ...planned }];
    // The first pass says its start line, as the start-line hint asks, so no pass is held for it.
    return { content: toolCalls.length ? (pass === 1 ? 'On it.' : '') : 'Done for now.', toolCalls, inputTokens: 1, outputTokens: 1, stopReason: toolCalls.length ? 'tool_use' : 'end_turn' };
  });
  await runV2Turn(MAIN);
  const rows = mockDb.current!.prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'tool' ORDER BY rowid").all(MAIN) as Array<{ content: string }>;
  return rows.flatMap((r) => (JSON.parse(r.content) as Array<{ content: string }>).map((b) => b.content));
}

beforeEach(() => {
  MAIN = `agent-main-${++run}`;
  calls = 0;
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
  db.pragma('foreign_keys = ON');
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, ?, 'm', 'idle', '{}', 'sensei')`).run(MAIN, MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  callModelSpy.mockReset();
  toolSpy.mockReset();
  toolSpy.mockImplementation(() => ({ content: NOTES, isError: false }));
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a repeated outside or long result is stopped like any other', () => {
  it('the same page of outside text, fenced with a fresh code each render: whole, pointer, pointer, then the stop, and the 5th is not run', async () => {
    // The fence is called anew for each render, so every page carries its own code, as the real executor's does.
    let first = '';
    toolSpy.mockImplementation(() => {
      const page = fenceExternal('web page', SITE, NOTES);
      if (!first) first = page;
      return { content: page, isError: false };
    });
    const seen = await turn([read, read, read, read, read]);
    expect(seen[0]).toBe(first);
    for (const again of [seen[1], seen[2]]) {
      expect(again).toContain(`${POINTER} call-1 earlier`);
      expect(again).toContain('tool_result_read({"id":"call-1"})');
      expect(again.length).toBeLessThan(300);
    }
    expect(seen[3]).toContain(STOPPED);
    expect(seen[3]).not.toContain(POINTER);
    expect(seen[4]).toContain(NOT_RUN);
    expect(toolSpy).toHaveBeenCalledTimes(4);
  });

  it('the same 100,000-character result, shown as a view that names each call: the 4th carries the stop notice', async () => {
    const BIG = lines(2300);
    expect(BIG.length).toBeGreaterThan(100_000);
    toolSpy.mockImplementation(() => ({ content: BIG, isError: false }));
    const seen = await turn([read, read, read, read]);
    expect(seen[0]).toContain('KEPT WHOLE, NOT ALL SHOWN');
    expect(seen[1]).toContain(`${POINTER} call-1 earlier`);
    expect(seen[3]).toContain(STOPPED);
    expect(seen[3]).not.toContain(POINTER);
  });

  it('pages that differ in one 8-digit hex word of the page itself: five new results, none stopped', async () => {
    let n = 0;
    toolSpy.mockImplementation(() => {
      n += 1;
      return { content: fenceExternal('web page', SITE, `ref ${n.toString(16).padStart(8, '0')}\n${NOTES}`), isError: false };
    });
    const seen = await turn([read, read, read, read, read]);
    expect(seen).toHaveLength(5);
    expect(seen.every((r) => r.includes('line 45: the notes') && !r.includes(POINTER) && !r.includes(STOPPED))).toBe(true);
    expect(toolSpy).toHaveBeenCalledTimes(5);
  });
});
