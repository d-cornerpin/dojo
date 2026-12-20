// A short follow-up on the owner's own turn is searched with more than its own words: his newest human rows of
// the recall window join the words of the served rows the window does not carry. Other turns' queries are unchanged.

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
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));

import { runMigrations } from '../../db/migrations.js';
import { buildPerTurnRecallQuery } from '../recall-lane.js';
import { insertMessage } from '../message-store.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import type { TurnAddress } from '../../agent/v2/turn-address.js';

const AGENT = 'agent-short-follow-up';

/** The owner's own turn whose served row is the ask at `messageId`. */
function ownerTurn(messageId: string): void {
  const ctx = openTurnContext(AGENT);
  ctx.address = { kind: 'person', isOwner: true, inboundChannel: 'dashboard', name: 'Owner' } as never;
  ctx.root = { kind: 'ask', id: messageId, sourceMessageId: messageId };
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, ?, 'idle', '1970-01-01')")
    .run(AGENT, AGENT);
});
afterEach(() => {
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a short follow-up recalls what the ask before it recalled', () => {
  it('the query carries the earlier window row and the newest served row', () => {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'I have a dentist appointment on Thursday afternoon.' });
    const served = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'can you move it to Friday?' });
    ownerTurn(served.id);
    const query = buildPerTurnRecallQuery(AGENT);
    expect(query).toContain('dentist');
    expect(query).toContain('Friday');
  });

  it('a served channel row joins after the window rows, and once', () => {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'The gallery booking needs a new date on the calendar.' });
    const served = insertMessage({
      agentId: AGENT, role: 'user', lane: 'owner', channel: 'imessage', senderId: '+15550001111',
      content: '[SOURCE: IMESSAGE FROM +15550001111] can you push the visit to Friday',
    });
    ownerTurn(served.id);
    const query = buildPerTurnRecallQuery(AGENT);
    expect(query).toContain('calendar');
    expect(query).toContain('push the visit to Friday');
    // The window rows lead, the served channel row follows them.
    expect(query.indexOf('calendar')).toBeLessThan(query.indexOf('Friday'));
    // No row's words appear twice: the served channel row speaks once.
    expect(query.indexOf('push the visit')).toBe(query.lastIndexOf('push the visit'));
  });

  it('a served row of his that fell out of the window still carries the query', () => {
    const served = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'please renew the library card before it lapses' });
    for (let i = 0; i < 11; i++) insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: `Working on the earlier request, step ${i}.` });
    ownerTurn(served.id);
    const query = buildPerTurnRecallQuery(AGENT);
    expect(query).toContain('renew the library card');
    expect(query.indexOf('library card')).toBe(query.lastIndexOf('library card'));
  });

  it('a contact turn still returns only the served row words', () => {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'Remember the garage key hides under the flower pot.' });
    const served = insertMessage({
      agentId: AGENT, role: 'user', lane: 'owner', channel: 'sms', senderId: '+15550002222',
      content: '[SOURCE: SMS FROM +15550002222] please cancel the standing table for Saturday evening',
    });
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: false, inboundChannel: 'sms', name: 'Guest' } as never;
    ctx.root = { kind: 'ask', id: served.id, sourceMessageId: served.id };
    const query = buildPerTurnRecallQuery(AGENT);
    expect(query).toContain('cancel the standing table');
    expect(query).not.toContain('flower pot');
  });
});
