// A reply of words plus a call written as text: the words keep their own row, and the call with its
// result is stored in a row of its own, so the model reads what its tool returned.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => { /* no-op */ } }));

import { runMigrations } from '../../../../../db/migrations.js';
import { insertMessageIfAbsent } from '../../../../../memory/message-store.js';
import { persistXmlFallbackCollapse } from '../xml-fallback.js';
import { findToolResult } from '../../../../../memory/kept-results.js';
import type { ExecuteContext, TurnToolResult } from '../index.js';

const AGENT = 'agent-text-call';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Main', 'idle', '{}')").run(AGENT);
});

const RESULT = { toolCallId: 'text_tool_x', name: 'file_read', content: 'The file says hello.', isError: false } as unknown as TurnToolResult;

function record(persistedContent: string, results: TurnToolResult[] = [RESULT]): void {
  const ctx = {
    agentId: AGENT, agent: { id: AGENT, name: 'Main' }, turnNumber: 1,
    result: { toolCalls: [{ id: 'text_tool_x', name: 'file_read', arguments: { arg: '/y' } }] },
    persistedContent, messageId: 'reply-1',
    effectiveModelIdForPersist: null, interAgentTurn: false, hasXmlFallbackTools: true,
  } as unknown as ExecuteContext;
  persistXmlFallbackCollapse(ctx, results);
}

const contentOf = (id: string): string | undefined =>
  (mockDb.current!.prepare('SELECT content FROM messages WHERE id = ?').get(id) as { content: string } | undefined)?.content;

describe('a text call beside words keeps its result', () => {
  it('the words stay as written and the call with its result follows in its own row', () => {
    insertMessageIfAbsent({ id: 'reply-1', agentId: AGENT, role: 'assistant', content: 'Reading.', turnNumber: 1 });
    record('Reading.');
    expect(contentOf('reply-1')).toBe('Reading.');
    const calls = contentOf('reply-1-calls');
    expect(calls).toContain('[Called file_read:');
    expect(calls).toContain('[Result: The file says hello.]');
    expect(calls).not.toContain('Reading.');
  });

  it('with no words the call and its result are stored under the reply id', () => {
    record('');
    expect(contentOf('reply-1')).toContain('[Called file_read:');
    expect(contentOf('reply-1')).toContain('[Result: The file says hello.]');
    expect(contentOf('reply-1-calls')).toBeUndefined();
  });

  it('a result too long for the view is kept whole under its call id', () => {
    record('', [{ ...RESULT, content: 'first lines [read the rest by id]', keptWhole: 'first lines and the last line' }]);
    expect(findToolResult(AGENT, 'text_tool_x')?.content).toBe('first lines and the last line');
  });
});
