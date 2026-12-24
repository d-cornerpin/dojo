// A time without a zone is on the Mac's clock, one that cannot be read is said so, and history prints local time.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: () => {},
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { createLeafSummary } from '../dag.js';
import { memoryGrep, memoryDescribe } from '../retrieval.js';

const AGENT = 'agent-clock';
const zone = process.env.TZ;
let message = '';
let summary = '';

beforeAll(() => {
  process.env.TZ = 'Etc/GMT+8'; // eight hours behind UTC
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Clock Desk', 'idle', '{}')").run(AGENT);
  message = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'the boiler hissed' }).id;
  mockDb.current.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(Date.parse('2026-01-05T21:30:00Z'), message);
  summary = createLeafSummary(AGENT, 'Boiler noise.', 3, [message], '2026-01-05 21:30:00', '2026-01-05 21:45:00').id;
});
afterAll(() => { process.env.TZ = zone; });

const search = (times: { since?: string; before?: string }): Promise<string> =>
  memoryGrep(AGENT, { pattern: 'boiler', scope: 'messages', ...times });

describe('history and the clock', () => {
  it('reads since and before without a zone as local time', async () => {
    expect(await search({ since: '2026-01-05T14:00:00' })).toMatch(/^No results found/);
    expect(await search({ before: '2026-01-05T14:00:00' })).toContain('>>>boiler<<<');
  });

  it('says why a time cannot be read', async () => {
    expect(await search({ since: 'yesterday' })).toContain('The time "yesterday" cannot be read as a date');
  });

  it('prints a message and a summary at their local time', () => {
    expect(memoryDescribe(AGENT, { id: message })).toContain('Created: Jan 5, 2026, 01:30 PM UTC-08:00');
    expect(memoryDescribe(AGENT, { id: summary })).toContain('Time Range: Jan 5, 2026, 01:30 PM UTC-08:00 - Jan 5, 2026, 01:45 PM UTC-08:00');
  });
});
