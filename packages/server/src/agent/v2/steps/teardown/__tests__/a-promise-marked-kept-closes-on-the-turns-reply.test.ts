// A promise marked kept before the reply has left closes when the turn's reply is delivered to its
// conversation, also after the turn, and stays owed when that reply never arrives.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../../../db/migrations.js';
import { promoteStartLineToAnswer, queueReply, recordDelivery, resolvePendingDelivery } from '../../../deliveries.js';
import { openCommitment } from '../../../../../work/store.js';
import { openTurnContext, endTurnContext } from '../../../../turn-context.js';
import { trackerHandlers } from '../../../../tools/cat/tracker.js';

const AGENT = 'agent-promise';
const CONV = 'conv-1';
const DASH = 'conv-2';
const TURN = 7;
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(db());
  db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'A', 'idle')").run(AGENT);
  db().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, 'imessage', '+15550100'), (?, ?, 'dashboard', 'owner')").run(CONV, AGENT, DASH, AGENT);
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

/** A promise from an earlier turn, marked kept before this turn has sent anything. */
async function markKept(): Promise<() => string> {
  const id = openCommitment({ agentId: AGENT, description: 'send the list', conversationId: CONV, turnNumber: 1, sourceMessageId: null })!;
  openTurnContext(AGENT).turnNumber = TURN;
  const out = await trackerHandlers['work_close_request:commitment']!({ agentId: AGENT, args: { id, disposition: 'kept' } } as never);
  expect(out.isError).toBe(false);
  return () => (db().prepare('SELECT state FROM work WHERE id = ?').get(id) as { state: string }).state;
}

/** The turn's written reply, queued for the person's phone. */
const queued = (conversationId = CONV): string => queueReply({
  agentId: AGENT, turnNumber: TURN, root: { kind: 'ask', id: 'm-1', sourceMessageId: 'm-1', conversationId } as never,
  text: 'Here is the list.', address: { channel: 'imessage', to: '+15550100' } as never,
})!.id;

describe('a promise marked kept before anything was delivered', () => {
  it('closes on the reply the dashboard shows', async () => {
    const state = await markKept();
    recordDelivery({ agentId: AGENT, tool: 'dashboard', channel: 'dashboard', conversationId: DASH, outcome: 'delivered' });
    expect(state(), 'another conversation keeps it owed').toBe('open');
    db().prepare('UPDATE work SET conversation_id = ?').run(DASH);
    recordDelivery({ agentId: AGENT, tool: 'dashboard', channel: 'dashboard', conversationId: DASH, outcome: 'delivered' });
    expect(state()).toBe('done');
  });

  it('closes when a queued reply arrives after the turn has ended', async () => {
    const state = await markKept();
    const reply = queued();
    endTurnContext(AGENT);
    expect(state()).toBe('open');
    resolvePendingDelivery(reply, { outcome: 'delivered' });
    expect(state()).toBe('done');
  });

  it('stays owed when the reply fails for good, or a later turn delivers', async () => {
    const state = await markKept();
    resolvePendingDelivery(queued(), { outcome: 'failed', detail: 'no such number' });
    expect(state()).toBe('open');
    openTurnContext(AGENT).turnNumber = TURN + 1;
    recordDelivery({ agentId: AGENT, tool: 'auto-route', channel: 'imessage', conversationId: CONV, outcome: 'delivered' });
    expect(state()).toBe('open');
  });

  it('closes when the start line it went with turns out to be the whole answer', async () => {
    const state = await markKept();
    recordDelivery({ agentId: AGENT, tool: 'engine-ack', channel: 'imessage', conversationId: CONV, outcome: 'delivered', payload: { text: 'Here it is.' } });
    expect(state()).toBe('open');
    promoteStartLineToAnswer(AGENT, TURN, CONV, 'Here it is.');
    expect(state()).toBe('done');
  });
});
