// A not-yet-condensed note says whose messages it stands for: a person's channel, an agent thread, engine notices, or
// the agent's own work.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage, type NewMessage } from '../message-store.js';
import { getMessagesByIds } from '../store.js';
import { placeholderText } from '../uncondensed-head.js';

const A = 'agent-note';
const B = 'agent-colleague';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'A', 'idle')").run(A);
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'B', 'idle')").run(B);
  mockDb.current.prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id, created_at) VALUES ('conv-teams', ?, 'teams', 'contact@example.com', datetime('now'))").run(A);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const row = (m: Partial<NewMessage>): string => insertMessage({ agentId: A, role: 'user', content: 'Words.', ...m } as NewMessage).id;
const from = (...ids: string[]): string => /messages? from (.*?), [A-Z][a-z]{2} \d/.exec(placeholderText(getMessagesByIds(ids)))![1];

it('each row is named by its own source, and several sources are all named', () => {
  const peer = row({ lane: 'a2a', sourceAgentId: B });
  const engine = row({ lane: 'events' });
  const teams = row({ lane: 'owner', channel: 'teams', senderId: 'contact@example.com', conversationId: 'conv-teams' });
  const owner = row({ lane: 'owner', channel: 'dashboard', senderId: 'owner' });
  const own = row({ role: 'assistant' });
  expect(from(peer)).toBe('an agent thread');
  expect(from(engine)).toBe('engine notices');
  expect(from(teams)).toBe('a Teams conversation');
  expect(from(owner)).toBe('the dashboard conversation');
  expect(from(own)).toBe("this agent's own work");
  expect(from(peer, engine, own)).toBe("an agent thread, engine notices and this agent's own work");
});
