// A tool result too long for the agent's view is kept whole in `kept_tool_results`, while the stored
// `tool` row carries only its start and end; the word search reads messages only, so a word in the
// MIDDLE of a kept result was unfindable. `searchKeptResults` looks inside the kept wholes: one
// line per hit, naming the tool, the call id and the exact stretch to read.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertToolRowKeepingWhole, searchKeptResults } from '../kept-results.js';
import { executeTool, toolResultOf } from '../../agent/tools/index.js';

const AGENT = 'agent-kept-search';
const PEER = 'agent-kept-search-peer';
const BIG_TOOL_USE_ID = 'call-big';
const BIG_TOOL_NAME = 'Bash';

/** The product's own write path: a short-view `tool` message row plus the whole, kept beside it. */
function storeKept(agentId: string, messageId: string, toolUseId: string, toolName: string, content: string): void {
  insertToolRowKeepingWhole(
    { id: messageId, agentId, role: 'tool', content: '[the view holds only the start and end]' },
    [{ toolUseId, toolName, content }],
  );
}

/** 60,000 characters whose only hold of `ERRNO-4471` is at the middle. */
function middleWordContent(): string {
  return 'x'.repeat(30_000) + 'ERRNO-4471' + 'y'.repeat(29_991);
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const ins = mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, ?, 'idle')");
  ins.run(AGENT, 'Kept Search');
  ins.run(PEER, 'Kept Search Peer');
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('searchKeptResults: the word search reaches inside a very long kept tool result', () => {
  it('finds a word held only at the middle of a 60,000-character kept whole and points at the place', () => {
    storeKept(AGENT, 'm-big', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent());

    const lines = searchKeptResults(AGENT, 'ERRNO-4471', 20);
    expect(lines).toHaveLength(1);
    const line = lines[0];
    expect(line).toContain(`id=${BIG_TOOL_USE_ID}`);
    expect(line).toContain(`[kept result of ${BIG_TOOL_NAME}, id=${BIG_TOOL_USE_ID}]`);
    expect(line).toContain('ERRNO-4471');
    expect(line).toContain(`call tool_result_read(id="${BIG_TOOL_USE_ID}", search="ERRNO")`);
  });

  it('never returns another agent\'s kept result', () => {
    storeKept(PEER, 'm-peer', 'call-peer', 'Bash', middleWordContent());

    expect(searchKeptResults(PEER, 'ERRNO-4471', 20)).toHaveLength(1);
    expect(searchKeptResults(AGENT, 'ERRNO-4471', 20)).toHaveLength(0);
  });

  it('a pattern of only one- and two-letter words finds nothing', () => {
    storeKept(AGENT, 'm-big', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent());

    expect(searchKeptResults(AGENT, 'a b c?', 20)).toHaveLength(0);
  });

  it('the result holding both search words is listed before the one holding one', () => {
    // The both-words result is stored FIRST (the older row), so only the score can lift it to the top.
    storeKept(AGENT, 'm-both', 'call-both', 'Bash', 'ERRNO appears here and 4471 appears there');
    storeKept(AGENT, 'm-one', 'call-one', 'Bash', 'ERRNO appears here only');

    const lines = searchKeptResults(AGENT, 'ERRNO-4471', 20);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('id=call-both');
    expect(lines[1]).toContain('id=call-one');
  });

  it('looks only at the newest 200 kept results: a word in the oldest of 201 is not found', () => {
    storeKept(AGENT, 'm-0', 'call-0', 'Bash', 'ERRNO sits in the oldest one');
    for (let i = 1; i <= 200; i++) storeKept(AGENT, `m-${i}`, `call-${i}`, 'Bash', 'nothing to find here');

    expect(searchKeptResults(AGENT, 'ERRNO', 20)).toHaveLength(0);
  });

  it('scans the text of only the newest 200 kept results, however many are kept', () => {
    let calls = 0;
    mockDb.current!.function('lower', { deterministic: true }, (text: unknown) => { calls++; return String(text).toLowerCase(); });
    for (let i = 0; i < 300; i++) storeKept(AGENT, `m-${i}`, `call-${i}`, 'Bash', 'ERRNO sits here');

    searchKeptResults(AGENT, 'ERRNO', 20);
    expect(calls).toBeLessThanOrEqual(200);
  });
});

describe('history_search: the tool lists a word search\'s kept-result hits under their own header', () => {
  it('a word held only at the middle of a kept whole is found through the tool', async () => {
    storeKept(AGENT, 'm-big', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent());

    const outcome = await executeTool(AGENT, { id: 'call-1', name: 'history_search', arguments: { pattern: 'ERRNO-4471' } });
    const text = toolResultOf(outcome).content;
    expect(text).toContain('=== INSIDE LONG TOOL RESULTS (1) ===');
    expect(text).toContain(`id=${BIG_TOOL_USE_ID}`);
    expect(text).toContain(`tool_result_read(id="${BIG_TOOL_USE_ID}"`);
  });

  it('a search limited by since lists only kept results from inside the dates', async () => {
    storeKept(AGENT, 'm-old', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent());
    mockDb.current!.prepare("UPDATE messages SET created_at = ? WHERE id = 'm-old'").run(Date.parse('2020-01-01T00:00:00Z'));
    const search = async (extra: object) => toolResultOf(await executeTool(AGENT, {
      id: 'call-1', name: 'history_search', arguments: { pattern: 'ERRNO-4471', ...extra },
    })).content;

    expect(await search({})).toContain('INSIDE LONG TOOL RESULTS');
    expect(await search({ since: '2024-01-01' })).not.toContain('INSIDE LONG TOOL RESULTS');
  });

  it('a word only in another agent\'s kept result is not found', async () => {
    storeKept(PEER, 'm-peer', 'call-peer', 'Bash', middleWordContent());

    const outcome = await executeTool(AGENT, { id: 'call-1', name: 'history_search', arguments: { pattern: 'ERRNO-4471' } });
    expect(toolResultOf(outcome).content).not.toContain('INSIDE LONG TOOL RESULTS');
  });

  it('a summaries search does not reach kept results', async () => {
    storeKept(AGENT, 'm-big', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent());

    const outcome = await executeTool(AGENT, { id: 'call-1', name: 'history_search', arguments: { pattern: 'ERRNO-4471', scope: 'summaries' } });
    expect(toolResultOf(outcome).content).not.toContain('INSIDE LONG TOOL RESULTS');
  });

  it('an exact-phrase (regex) search does not reach kept results', async () => {
    storeKept(AGENT, 'm-big', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent());

    const outcome = await executeTool(AGENT, { id: 'call-1', name: 'history_search', arguments: { pattern: 'ERRNO-4471', mode: 'regex' } });
    expect(toolResultOf(outcome).content).not.toContain('INSIDE LONG TOOL RESULTS');
  });
});