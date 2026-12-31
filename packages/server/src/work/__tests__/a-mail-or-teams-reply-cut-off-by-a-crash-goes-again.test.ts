// A crash in the middle of a mail or Teams reply to the person who wrote: the agent is told to send it again when it
// cannot tell. The same reply into another thread or chat goes to somebody else, so it is checked first.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { askIdForMessage, claimAsk, stampClaimingTurn } from '../store.js';
import { recordHandBack, handBackFactsFor } from '../hand-back-facts.js';
import { insertMessage, insertMessageIfAbsent } from '../../memory/message-store.js';

const AGENT = 'courier';

/** What the agent is told after its turn on a message of a contact died inside `tool` called with `input`. */
function toldAfterDyingInside(channel: 'email' | 'teams', tool: string, input: object): string {
  const db = mockDb.current!;
  db.prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id, thread_root) VALUES ('conv-1', ?, ?, 'kim@example.com', ?)")
    .run(AGENT, channel, channel === 'teams' ? 'chat-1' : 'thread-1');
  insertMessage({
    id: 'm-1', agentId: AGENT, role: 'user', content: 'Can you do Saturday?', lane: 'owner', channel, senderId: 'kim@example.com',
    authorized: true, conversationId: 'conv-1', externalMessageId: 'mail-1', inboundMeta: JSON.stringify({ channel, authorized: true, relation: 'known_contact', sender: 'kim@example.com' }),
  } as never);
  const ask = askIdForMessage('m-1');
  claimAsk(ask, AGENT);
  stampClaimingTurn(ask, 7);
  insertMessageIfAbsent({ id: 'u-c1', agentId: AGENT, role: 'assistant', turnNumber: 7,
    content: JSON.stringify([{ type: 'tool_use', id: 'c1', name: tool, input }]) } as never);
  recordHandBack({ id: ask, agent_id: AGENT, turn_number: 7, effectful_calls: 0 }, 'boot reconciliation');
  return handBackFactsFor(ask)!;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')").run(AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe.each([
  ['email', 'gmail_reply', { message_id: 'mail-1', body: 'Yes.' }, { message_id: 'mail-9', body: 'Yes.' }],
  ['email', 'outlook_reply', { message_id: 'mail-1', body: 'Yes.' }, { message_id: 'mail-9', body: 'Yes.' }],
  ['teams', 'teams_send_message', { chat_id: 'chat-1', message: 'Yes.' }, { chat_id: 'chat-9', message: 'Yes.' }],
] as const)('a crash in the middle of a reply (%s, %s)', (channel, tool, toTheWriter, toAnother) => {
  it('to the person who wrote: it goes again when the agent cannot tell', () => {
    expect(toldAfterDyingInside(channel, tool, toTheWriter)).toContain('If you cannot tell, send it again; a duplicate is the lesser harm.');
  });

  it('to somebody else: it is checked first', () => {
    expect(toldAfterDyingInside(channel, tool, toAnother)).toContain('Do not send it again unless you can check');
  });
});
