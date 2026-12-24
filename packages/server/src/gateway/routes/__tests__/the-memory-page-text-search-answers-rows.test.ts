// The Memory page's Text search gets a list of rows from its route, from the places it asked to search.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { SearchResult } from '@dojo/shared';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: () => {},
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { createLeafSummary } from '../../../memory/dag.js';
import { memoryRouter } from '../memory.js';

const AGENT = 'agent-search-page';
let messageId = '';
let summaryId = '';

beforeAll(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Search Desk', 'idle', '{}')").run(AGENT);
  messageId = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'The boiler was serviced?' }).id;
  summaryId = createLeafSummary(AGENT, 'The boiler service is booked.', 7, [messageId], '2026-01-05 10:00:00', '2026-01-05 11:00:00').id;
});

const search = async (query: string): Promise<SearchResult[]> => {
  const res = await memoryRouter.request(`/${AGENT}/search?${query}`);
  return ((await res.json()) as { data: SearchResult[] }).data;
};

describe('the Memory page text search', () => {
  it('answers rows for both places, marks and all left out', async () => {
    const rows = await search('q=boiler%3F&scope=both&limit=20');
    expect(rows.map((r) => [r.type, r.id])).toEqual([['message', messageId], ['summary', summaryId]]);
    expect(rows[0].snippet).toBe('The boiler was serviced?');
    expect(rows[1].timestamp).toBe('2026-01-05T11:00:00Z');
  });

  it('searches only where it was asked to', async () => {
    expect((await search('q=boiler&scope=messages')).map((r) => r.type)).toEqual(['message']);
    expect((await search('q=boiler&scope=summaries')).map((r) => r.type)).toEqual(['summary']);
  });

  it('answers an empty list for words held nowhere', async () => {
    expect(await search('q=zeppelin')).toEqual([]);
  });
});
