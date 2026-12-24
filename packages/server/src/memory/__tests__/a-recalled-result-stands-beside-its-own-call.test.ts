// Several tool calls made at once store all their results in one row: recall prints each beside its own call.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { recallRecentThread } from '../recall.js';

const A = 'agent-parallel';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'A', 'idle')").run(A);
  insertMessage({ agentId: A, role: 'user', lane: 'owner', senderId: 'owner', content: 'Read both.' });
  insertMessage({ agentId: A, role: 'assistant', content: JSON.stringify([
    { type: 'tool_use', id: 't1', name: 'file_read', input: { path: 'a.txt' } },
    { type: 'tool_use', id: 't2', name: 'web_fetch', input: { url: 'https://example.com' } },
  ]) });
  insertMessage({ agentId: A, role: 'tool', content: JSON.stringify([
    { type: 'tool_result', tool_use_id: 't1', content: 'A'.repeat(250) },
    { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'the page' }] },
  ]) });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const recall = (includeToolCalls: boolean): string[] =>
  recallRecentThread(A, { turnCount: 5, includeToolCalls, includeToolResults: true, truncateToolResultChars: 200, scope: 'all' }).split('\n');

describe('a recalled result stands beside its own call', () => {
  it('each call is followed by its own result, cut on its own, and the footer asks for nothing already given', () => {
    const out = recall(true);
    const second = out.findIndex((l) => l.includes('(called: web_fetch'));
    expect(out[second - 1]).toContain('[truncated, 50 more chars');
    expect(out[second - 2]).toContain('(result: file_read) AAA');
    expect(out[second + 1]).toMatch(/\(result: web_fetch\) the page$/);
    expect(out.join('\n').match(/the page/g)).toHaveLength(1);
    expect(out.join('\n')).not.toContain('include_tool_calls=true');
  });

  it('with the calls left out every result is still printed once', () => {
    const out = recall(false).join('\n');
    expect(out.match(/\(result\) /g)).toHaveLength(2);
    expect(out).toContain('(result) the page');
  });
});
