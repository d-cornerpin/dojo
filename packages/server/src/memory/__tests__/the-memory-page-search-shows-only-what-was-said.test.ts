// The Memory page's search shows words that were said; the agent's own search still finds tool results.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { memoryGrep, searchMemoryRows } from '../retrieval.js';

const say = (role: 'user' | 'assistant' | 'tool', content: string) => insertMessage({ agentId: 'a1', role, lane: 'owner', content }).id;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('a1', 'Desk', 'idle')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the search of the Memory page', () => {
  it('leaves tool results out, shows a block message as text, and no tool row takes a place', async () => {
    const plain = say('user', 'When do I see the dentist?');
    const mixed = say('assistant', JSON.stringify([
      { type: 'text', text: 'I look up the dentist now.' }, { type: 'tool_use', id: 'tu1', name: 'calendar_read', input: { q: 'dentist' } },
    ]));
    for (let i = 0; i < 5; i++) say('tool', JSON.stringify([{ type: 'tool_result', tool_use_id: `tu${i}`, content: 'dentist dentist dentist' }]));

    const rows = await searchMemoryRows('a1', { query: 'dentist', scope: 'messages', limit: 2 });
    expect(new Map(rows.map((r) => [r.id, r.snippet]))).toEqual(new Map([[plain, 'When do I see the dentist?'], [mixed, 'I look up the dentist now.']]));
    expect(await memoryGrep('a1', { pattern: 'dentist', scope: 'messages' })).toContain('(tool)');
  });
});
