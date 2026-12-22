// Reading the answer of an earlier `tool_result_read` is the same read of the result behind that read: a chain
// of reads each naming the call before it is one call repeated, so the repeat rule counts it and stops it like
// any other. Through the real turn entry (`runV2Turn`); `tool_result_read` and the lift run on the real executor.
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
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-read-of-read', 'dojo.db'),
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
    // The read and the lift are the real ones; a stand-in result is admitted as the real executor admits one.
    executeTool: async (agentId: string, tc: { id: string; name: string }) => {
      if (tc.name === 'tool_result_read' || tc.name === 'continue_repeating') {
        return actual.executeTool(agentId, tc as Parameters<typeof actual.executeTool>[1]);
      }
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

// A fresh agent per case: the rule's window lives in the process, keyed by agent and turn.
let MAIN = '';
let run = 0;
let calls = 0;
const STOPPED = 'the engine has stopped';
const NOT_RUN = 'not run';

type Call = { name: string; arguments: Record<string, unknown> };
const read: Call = { name: 'file_read', arguments: { path: '/tmp/notes.md' } };
const rb = (id: string): Call => ({ name: 'tool_result_read', arguments: { id } });
const fromLine = (id: string, line: number): Call => ({ name: 'tool_result_read', arguments: { id, from_line: line } });
const linesTo = (id: string, from: number, to: number): Call => ({ name: 'tool_result_read', arguments: { id, from_line: from, to_line: to } });
const lift = (reason: string): Call => ({ name: 'continue_repeating', arguments: { reason } });
const once = (text: string, needle: string): number => text.split(needle).length - 1;

// Five short lines; the marker word appears once in the body. A second numbering would read `1\t1\talpha one`.
const SHORT = ['alpha one', 'beta two', 'gamma three', 'delta four', 'the marigot sits in the first result'].join('\n');
// A 40-line ledger whose 10th, 20th, 30th and 40th lines say so in words (no digits next to a tab anywhere).
const LEDGER = Array.from({ length: 40 }, (_, i) => {
  const named: Record<number, string> = { 10: 'the tenth note of the ledger', 20: 'the twentieth note of the ledger', 30: 'the thirtieth note of the ledger', 40: 'the fortieth note of the ledger' };
  return named[i + 1] ?? `an ordinary note of the ledger number ${i + 1}`;
}).join('\n');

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
  toolSpy.mockImplementation(() => ({ content: SHORT, isError: false }));
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('reading a read again is the same read', () => {
  it('a chain of reads each naming the call before it: one page once, the 4th read stopped, the 5th not run', async () => {
    const seen = await turn([read, rb('call-1'), rb('call-2'), rb('call-3'), rb('call-4'), rb('call-5')]);
    expect(seen).toHaveLength(6);
    for (const page of [seen[1], seen[2], seen[3]]) {
      expect(page).toContain('the marigot sits in the first result');
      expect(once(page, 'marigot')).toBe(1);
      expect(page).not.toMatch(/\d\t\d+\t/);   // one column of line numbers, never a numbering of a numbering
    }
    expect(seen[4]).toContain(STOPPED);
    expect(seen[5]).toContain(NOT_RUN);
    expect(toolSpy).toHaveBeenCalledTimes(1);  // the reads are reads of what is stored, not fresh work
  });

  it('after that stop, continue_repeating with a reason lets the read run again', async () => {
    const seen = await turn([
      read, rb('call-1'), rb('call-2'), rb('call-3'), rb('call-4'),
      lift('the page in hand is the last thing the job still needs to copy'), rb('call-5'),
    ]);
    expect(seen[4]).toContain(STOPPED);
    expect(seen[5]).toMatch(/^Continuing/);
    expect(seen[6]).toContain('the marigot sits in the first result');
    expect(seen[6]).not.toContain(NOT_RUN);
    expect(seen[6]).not.toContain(STOPPED);
    expect(seen[6]).not.toMatch(/\d\t\d+\t/);
  });

  it('the place of the read it reads: with no place the same lines again, a named line is of the first result', async () => {
    toolSpy.mockImplementation(() => ({ content: LEDGER, isError: false }));
    const seen = await turn([read, linesTo('call-1', 10, 20), rb('call-2'), fromLine('call-3', 30)]);
    expect(seen[1]).toMatch(/^10\tthe tenth note of the ledger/m);
    expect(seen[1]).toMatch(/^20\tthe twentieth note of the ledger/m);
    expect(seen[2]).toBe(seen[1]);             // a read of that page with no place is the same page of the ledger
    expect(seen[2]).not.toMatch(/\d\t\d+\t/);
    expect(seen[3]).toMatch(/^30\tthe thirtieth note of the ledger/m);
    expect(seen[3]).toMatch(/^40\tthe fortieth note of the ledger/m);   // the earlier to_line does not carry over
    expect(seen[3]).not.toContain('past its end');
  });

  it('reads of four different results one after the other: none is stopped', async () => {
    const herbs = ['marigot', 'sage', 'thyme', 'fennel'];
    let sets = 0;
    toolSpy.mockImplementation(() => ({ content: `the ${herbs[sets++]} basket holds its one note`, isError: false }));
    const seen = await turn([
      { name: 'file_read', arguments: { path: '/tmp/a.md' } }, { name: 'file_read', arguments: { path: '/tmp/b.md' } },
      { name: 'file_read', arguments: { path: '/tmp/c.md' } }, { name: 'file_read', arguments: { path: '/tmp/d.md' } },
      rb('call-1'), rb('call-2'), rb('call-3'), rb('call-4'),
    ]);
    expect(seen).toHaveLength(8);
    expect(seen.every((r) => !r.includes(STOPPED) && !r.includes(NOT_RUN))).toBe(true);
    herbs.forEach((herb, i) => {
      expect(once(seen[4 + i], herb)).toBe(1);
      expect(seen[4 + i]).not.toMatch(/\d\t\d+\t/);
    });
    expect(toolSpy).toHaveBeenCalledTimes(4);
  });
});
