// The channel a turn's instructions speak for is that of the message that started it, not of a later one.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => state.db }));

import { runMigrations } from '../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { resolveInboundContext } from '../assembler.js';

const AGENT = 'agent-desk';
const db = (): Database.Database => state.db as Database.Database;
const message = (id: string, channel: string, at: number, meta: object | null): void => {
  db().prepare("INSERT INTO messages (id, agent_id, role, content, channel, inbound_meta, created_at) VALUES (?, ?, 'user', 'hello', ?, ?, ?)")
    .run(id, AGENT, channel, meta ? JSON.stringify(meta) : null, at);
};

beforeEach(() => {
  state.db = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Desk', 'idle')").run(AGENT);
  message('call', 'phone', 1_767_261_600_000, { channel: 'phone', sender: '+12025550142', phoneFromNumber: '+12025550142' });
  message('typed', 'dashboard', 1_767_261_605_000, null);
});
afterEach(() => endTurnContext(AGENT));

describe('a dashboard message during a call', () => {
  it('leaves the call turn on the phone, with the other party', () => {
    openTurnContext(AGENT).root = { kind: 'ask', id: 'call', sourceMessageId: 'call' };
    expect(resolveInboundContext(AGENT)).toMatchObject({ inboundChannel: 'phone', phoneFromNumber: '+12025550142' });
  });

  it('outside a turn the newest message still answers', () => {
    expect(resolveInboundContext(AGENT).inboundChannel).not.toBe('phone');
  });
});
