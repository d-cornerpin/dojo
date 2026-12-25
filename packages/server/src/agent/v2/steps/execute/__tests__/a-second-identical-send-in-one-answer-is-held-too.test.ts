// A send written twice in the same answer is held twice with the same words, since the model has not read the
// reason when it wrote the twin; the identical call in a later answer goes. A text to the owner with no reason
// to hold it goes at once, twice in one answer included.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { ToolCall } from '@dojo/shared';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../../../db/migrations.js';
import { writeToolReceipt } from '../../../../../receipts/store.js';
import { asTurn, OnceKeys, type TurnRoot } from '../../../../turn-context.js';
import { initState } from '../../../state.js';
import { runRefusalGates } from '../refusal-gates.js';
import { turnRow } from '../../../__tests__/helpers/live-turn.js';

const AGENT = randomUUID();
const ASK: TurnRoot = { kind: 'ask', id: randomUUID(), sourceMessageId: null };
const OWNER = '+12025550122';
const OTHER = '+13035550111';
const TEXT = 'Time to water the seedlings.';

const send = (recipient: string): ToolCall => ({ id: randomUUID(), name: 'imessage_send', arguments: { recipient, message: TEXT } });

/** The given calls of one answer on turn 2, a reminder turn serving the request turn 1 served: each refusal's content, or null when it goes. */
function sendsOnTurnTwo(toolCalls: ToolCall[], seen: Set<string>): Array<string | null> {
  turnRow(AGENT, 2, ASK, true);
  const state = initState({ agentId: AGENT, turnNumber: 2, lastUserMessageContent: null } as never);
  return toolCalls.map((tc) => runRefusalGates(state as never, tc as never,
    { agentId: AGENT, turnNumber: 2, turnCtx: { root: ASK, turnNumber: 2, servedWork: { taskKind: 'reminder' }, refusedOnceSigs: seen },
      result: { toolCalls } } as never).refusal?.content ?? null);
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare(`INSERT OR REPLACE INTO config (key, value, updated_at) VALUES ('imessage_approved_senders', ?, datetime('now'))`)
    .run(JSON.stringify([{ address: OTHER, name: 'First' }, { address: OWNER, name: 'Keeper', is_primary: true }]));
  // Turn 1, serving the same request, already sent this text to the same person.
  turnRow(AGENT, 1, ASK);
  asTurn(AGENT, { turnNumber: 1, root: ASK, convKey: null }, () => writeToolReceipt({
    agentId: AGENT, tool: 'imessage_send', tier: 3, verified: false, basis: 'exit-code', recipient: OTHER, sentText: TEXT, skipAudit: true,
  }));
});

describe('a second identical send in one answer is held too', () => {
  it('a send written twice in one answer is held with the same words', () => {
    const refusals = sendsOnTurnTwo([send(OTHER), send(OTHER)], new OnceKeys());
    expect(refusals[0]).not.toBeNull();
    expect(refusals[1]).toBe(refusals[0]);
  });

  it('the identical send in a new answer goes, with the same set', () => {
    const seen = new OnceKeys();
    sendsOnTurnTwo([send(OTHER), send(OTHER)], seen);
    expect(sendsOnTurnTwo([send(OTHER)], seen)[0]).toBeNull();
  });

  it('a text to the owner with no reason to hold it, written twice in one answer, goes', () => {
    expect(sendsOnTurnTwo([send(OWNER), send(OWNER)], new OnceKeys())[0]).toBeNull();
  });
});
