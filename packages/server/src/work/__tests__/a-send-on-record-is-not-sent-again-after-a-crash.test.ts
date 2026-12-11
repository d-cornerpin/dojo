// After a crash the Dojo reads its own send records before it calls a send unknown: a send with a receipt is told
// as gone and is not made again; one with no record goes again only to the person the request serves.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { receiptOfSend, writeToolReceipt } from '../../receipts/store.js';
import { runWithToolCallId } from '../../agent/turn-state.js';
import { asTurn } from '../../agent/turn-context.js';
import { askIdForMessage, claimAsk, stampClaimingTurn } from '../store.js';
import { recordHandBack, handBackFactsFor } from '../hand-back-facts.js';
import { insertMessage, insertMessageIfAbsent } from '../../memory/message-store.js';

const AGENT = 'courier';
const OWNER = '+16065550100';
const db = (): Database.Database => mockDb.current!;

/** A send's receipt, written as a send door writes it: inside the tool call `callId`, in a turn serving request m-1. */
const receipt = (callId: string, recipient: string, sentText: string): Promise<string> =>
  runWithToolCallId(AGENT, callId, async () => asTurn(AGENT, { turnNumber: null, root: { kind: 'ask', id: 'm-1', sourceMessageId: null }, convKey: null },
    () => writeToolReceipt({ agentId: AGENT, tool: 'imessage_send', tier: 3, verified: false, basis: 'exit-code', recipient, sentText, skipAudit: true })));

/** The owner's dashboard request m-1, claimed by turn 7, whose process died inside one `imessage_send` to `recipient`. */
function deadTurnInsideASendTo(recipient: string): void {
  insertMessage({
    id: 'm-1', agentId: AGENT, role: 'user', content: 'can you check the roof quote?', lane: 'owner', channel: 'dashboard',
    senderId: 'owner', authorized: true, conversationId: 'conv-1', inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  } as never);
  claimAsk(askIdForMessage('m-1'), AGENT);
  stampClaimingTurn(askIdForMessage('m-1'), 7);
  db().prepare(
    `INSERT INTO turns (agent_id, turn_number, kind, root_kind, root_id, source_message_id, conv_key, started_at, answered, effectful_calls, pickup_seq)
     VALUES (?, 7, 'user', 'ask', 'm-1', 'm-1', 'owner', datetime('now'), 0, 0, (SELECT COALESCE(MAX(seq), 0) FROM messages))`,
  ).run(AGENT);
  insertMessageIfAbsent({ id: 'u-c1', agentId: AGENT, role: 'assistant', turnNumber: 7,
    content: JSON.stringify([{ type: 'tool_use', id: 'c1', name: 'imessage_send', input: { recipient, message: 'The roof quote is fine.' } }]) } as never);
}
/** What the turn that serves the request again is told about the dead turn. */
function handedBack(): string {
  recordHandBack({ id: askIdForMessage('m-1'), agent_id: AGENT, turn_number: 7, effectful_calls: 0 }, 'boot reconciliation');
  return handBackFactsFor(askIdForMessage('m-1'))!;
}

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')").run(AGENT);
  d.prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')").run(AGENT);
  d.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true }]));
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the send records answer whether a send went', () => {
  it('by the tool call that made it', async () => {
    const id = await receipt('c1', OWNER, 'The roof quote is fine.');
    expect(db().prepare('SELECT COUNT(*) AS n FROM tool_receipts').get()).toEqual({ n: 1 });
    expect(receiptOfSend(AGENT, { callId: 'c1' })).toBe(id);
    expect(receiptOfSend(AGENT, { callId: 'c-other' })).toBeNull();
  });

  it('by what was sent, to whom, for which request and since when', async () => {
    const id = await receipt('c1', OWNER, 'The roof quote is fine.');
    const sent = { tool: 'imessage_send', recipient: OWNER, sentText: 'The roof quote is fine.', rootKind: 'ask', rootId: 'm-1', since: '2000-01-01 00:00:00' };
    expect(receiptOfSend(AGENT, sent)).toBe(id);
    expect(receiptOfSend(AGENT, { ...sent, sentText: 'Other words.' })).toBeNull();
    expect(receiptOfSend(AGENT, { ...sent, rootId: 'm-2' })).toBeNull();
    expect(receiptOfSend(AGENT, { ...sent, since: '2999-01-01 00:00:00' })).toBeNull();
  });
});

describe('after a crash, a send is checked against the send records', () => {
  it('a send with a receipt on record is told as gone, not as unknown', async () => {
    deadTurnInsideASendTo(OWNER);
    await receipt('c1', OWNER, 'The roof quote is fine.');
    const told = handedBack();
    expect(told).toContain('imessage_send');
    expect(told).toContain('(went: receipt on record)');
    expect(told).not.toContain('no result was recorded');
    expect(told).not.toContain('could not be identified');
  });

  it('with no record, a send to the person the request serves is to be sent again', () => {
    deadTurnInsideASendTo(OWNER);
    expect(handedBack()).toContain('it may not have gone. If you cannot tell, send it again; a duplicate is the lesser harm.');
  });

  it('with no record, a send to someone else is not sent again without a check', () => {
    deadTurnInsideASendTo('+16065550199');
    const told = handedBack();
    expect(told).toContain('nothing shows it went. Do not send it again unless you can check; tell the person you are serving that it may not have reached them.');
    expect(told).not.toContain('a duplicate is the lesser harm');
  });
});
