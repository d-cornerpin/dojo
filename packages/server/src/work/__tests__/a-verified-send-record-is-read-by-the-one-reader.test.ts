// One reader answers whether a send is on record; asking only for an engine-verified one is a parameter on that
// reader, never a second query beside it.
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

const AGENT = 'courier';
const db = (): Database.Database => mockDb.current!;

/** A send's receipt, written as a send door writes it: inside the tool call `callId`, verified or not. */
const receipt = (callId: string, verified: boolean): Promise<string> =>
  runWithToolCallId(AGENT, callId, async () => asTurn(AGENT, { turnNumber: null, root: { kind: 'ask', id: 'm-1', sourceMessageId: null }, convKey: null },
    () => writeToolReceipt({ agentId: AGENT, tool: 'send_to_agent', tier: 1, verified, basis: 'provider-id', recipient: 'peer', skipAudit: true })));

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')").run(AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the one reader of the send records can ask for the verified record only', () => {
  it('an unverified record proves the send went, and only a verified one passes the verified filter', async () => {
    const unverified = await receipt('c1', false);
    const verified = await receipt('c2', true);

    expect(receiptOfSend(AGENT, { callId: 'c1' })).toBe(unverified);
    expect(receiptOfSend(AGENT, { callId: 'c2' })).toBe(verified);
    expect(receiptOfSend(AGENT, { callId: 'c1', verified: true })).toBeNull();
    expect(receiptOfSend(AGENT, { callId: 'c2', verified: true })).toBe(verified);
  });
});
