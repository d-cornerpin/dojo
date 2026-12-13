// A task says who made it: the owner on the dashboard, an agent when the owner asked, or an agent on its own.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

import { getTask } from '../schema.js';
import { createWorkTable, seedTrackerTask } from '../../work/__tests__/work-fixture.js';

interface Msg { id: string; content?: string; channel?: string | null; source_agent_id?: string | null; inbound_meta?: string | null; role?: string }

function seedMessage(m: Msg): void {
  mockDb.current!.prepare(
    `INSERT INTO messages (id, content, lane, channel, source_agent_id, inbound_meta, role) VALUES (?, ?, 'main', ?, ?, ?, ?)`,
  ).run(m.id, m.content ?? 'Please set up a weekly check.', m.channel ?? null, m.source_agent_id ?? null,
    m.inbound_meta ?? null, m.role ?? 'user');
}

const madeBy = (id: string, extra: Record<string, unknown>): string | undefined => {
  seedTrackerTask(mockDb.current!, { id, agentId: 'a1', createdBy: 'a1', ...extra });
  return getTask(id)!.madeBy;
};

beforeEach(() => {
  const db = new Database(':memory:');
  createWorkTable(db);
  db.exec('CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, status TEXT)');
  db.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)').run('a1', 'Kite', 'idle');
  db.exec(`CREATE TABLE messages (id TEXT PRIMARY KEY, content TEXT, lane TEXT, channel TEXT, source_agent_id TEXT,
    a2a_thread_id TEXT, a2a_intent TEXT, a2a_requires_response INTEGER, inbound_meta TEXT, origin_intent TEXT,
    sender_id TEXT, role TEXT)`);
  mockDb.current = db;
});

describe('a task says who made it', () => {
  it('says the owner made a task he made on the dashboard', () => {
    expect(madeBy('t1', { origin_kind: 'user_direct' })).toBe('Made by you');
  });

  it('says the agent made it when the owner asked on the dashboard', () => {
    seedMessage({ id: 'm-dash' });
    expect(madeBy('t2', { origin_kind: 'model', source_message_id: 'm-dash' })).toBe('Made by Kite when you asked');
  });

  it('says the agent made it when the owner asked by iMessage', () => {
    seedMessage({ id: 'm-imsg', channel: 'imessage', inbound_meta: '{"channel":"imessage","relation":"owner"}' });
    expect(madeBy('t3', { origin_kind: 'model', source_message_id: 'm-imsg' })).toBe('Made by Kite when you asked');
  });

  it('does not credit the owner for a request from another agent', () => {
    seedMessage({ id: 'm-a2a', source_agent_id: 'a2' });
    expect(madeBy('t4', { origin_kind: 'model', source_message_id: 'm-a2a' })).toBe('Made by Kite');
  });

  it('does not credit the owner for an unconfirmed email', () => {
    seedMessage({ id: 'm-mail', channel: 'email', inbound_meta: '{"channel":"email","relation":"owner"}' });
    expect(madeBy('t5', { origin_kind: 'model', source_message_id: 'm-mail' })).toBe('Made by Kite');
  });

  it('says only the agent when there is no request or it is missing', () => {
    expect(madeBy('t6', { origin_kind: 'model' })).toBe('Made by Kite');
    expect(madeBy('t6b', { origin_kind: 'model', source_message_id: 'm-none' })).toBe('Made by Kite');
  });

  it('names the stored creator on an old row with no origin', () => {
    expect(madeBy('t7', {})).toBe('Made by Kite');
  });

  it('does not take an assistant row for the owner', () => {
    seedMessage({ id: 'm-asst', role: 'assistant' });
    expect(madeBy('t8', { origin_kind: 'model', source_message_id: 'm-asst' })).toBe('Made by Kite');
  });
});
