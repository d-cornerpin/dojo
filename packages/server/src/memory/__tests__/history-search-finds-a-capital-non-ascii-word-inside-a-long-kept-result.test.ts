// The kept text is folded by SQLite `lower()`, which folds only the ASCII letters A to Z, while the search words
// were folded by JavaScript, which folds every letter. A pattern with a capital non-ASCII letter (Überweisung)
// was therefore looked for in a shape the kept text never takes, so the word was unfindable even when typed
// exactly as it is stored.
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
import { insertToolRowKeepingWhole } from '../kept-results.js';
import { executeTool, toolResultOf } from '../../agent/tools/index.js';

const AGENT = 'agent-kept-search';
const BIG_TOOL_USE_ID = 'call-big';
const BIG_TOOL_NAME = 'Bash';

/** The product's own write path: a short-view `tool` message row plus the whole, kept beside it. */
function storeKept(agentId: string, messageId: string, toolUseId: string, toolName: string, content: string): void {
  insertToolRowKeepingWhole(
    { id: messageId, agentId, role: 'tool', content: '[the view holds only the start and end]' },
    [{ toolUseId, toolName, content }],
  );
}

/** 60,000 characters whose only hold of `word` is at the middle. */
function middleWordContent(word: string): string {
  const padding = 60_000 - word.length;
  return 'x'.repeat(Math.floor(padding / 2)) + word + 'y'.repeat(Math.ceil(padding / 2));
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, ?, 'idle')").run(AGENT, 'Kept Search');
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('history_search: a search word with a capital non-ASCII letter is found inside a long kept result', () => {
  const search = async (pattern: string) => toolResultOf(await executeTool(AGENT, {
    id: 'call-1', name: 'history_search', arguments: { pattern },
  })).content;

  it('finds "Überweisung" held only at the middle of a 60,000-character kept whole', async () => {
    storeKept(AGENT, 'm-big', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent('Überweisung'));

    const text = await search('Überweisung');
    expect(text).toContain('=== INSIDE LONG TOOL RESULTS (1) ===');
    expect(text).toContain(`id=${BIG_TOOL_USE_ID}`);
  });

  it('finds "Ärger" held only at the middle of a 60,000-character kept whole', async () => {
    storeKept(AGENT, 'm-big', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent('Ärger'));

    const text = await search('Ärger');
    expect(text).toContain('=== INSIDE LONG TOOL RESULTS (1) ===');
    expect(text).toContain(`id=${BIG_TOOL_USE_ID}`);
  });

  it('still finds "ERRNO-4471" when searched with lower-case letters', async () => {
    storeKept(AGENT, 'm-big', BIG_TOOL_USE_ID, BIG_TOOL_NAME, middleWordContent('ERRNO-4471'));

    const text = await search('errno-4471');
    expect(text).toContain('=== INSIDE LONG TOOL RESULTS (1) ===');
    expect(text).toContain(`id=${BIG_TOOL_USE_ID}`);
  });
});
