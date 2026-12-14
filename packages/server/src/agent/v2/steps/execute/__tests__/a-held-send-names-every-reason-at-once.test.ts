// A send held for two reasons is held once, naming both; the identical call then goes. A text to the owner with no
// reason to hold it goes at once.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../../../db/migrations.js';
import { writeToolReceipt } from '../../../../../receipts/store.js';
import { asTurn, type TurnRoot } from '../../../../turn-context.js';
import { initState } from '../../../state.js';
import { runRefusalGates } from '../refusal-gates.js';
import { turnRow } from '../../../__tests__/helpers/live-turn.js';

const AGENT = randomUUID();
const ASK: TurnRoot = { kind: 'ask', id: randomUUID(), sourceMessageId: null };
const OWNER = '+12025550122';
const OTHER = '+13035550111';
const TEXT = 'Time to water the seedlings.';

/** One text on turn 2, a reminder turn serving the request turn 1 served: the refusal's words, or null when it goes. */
function textOnTurnTwo(recipient: string, seen: Set<string>): string | null {
  turnRow(AGENT, 2, ASK, true);
  const state = initState({ agentId: AGENT, turnNumber: 2, lastUserMessageContent: null } as never);
  return runRefusalGates(state as never, { id: randomUUID(), name: 'imessage_send', arguments: { recipient, message: TEXT } } as never,
    { agentId: AGENT, turnNumber: 2, turnCtx: { root: ASK, turnNumber: 2, servedWork: { taskKind: 'reminder' }, refusedOnceSigs: seen },
      result: { toolCalls: [] } } as never).refusal?.content ?? null;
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

describe('a held send names every reason at once', () => {
  it('a repeat of a sent text to someone who did not ask, on a reminder turn: one refusal naming both; the identical call goes', () => {
    const seen = new Set<string>();
    const refusal = textOnTurnTwo(OTHER, seen);
    expect(refusal?.match(/repeat/gi)).toHaveLength(1);
    expect(refusal).toBe(`[Engine: nothing ran] Not sent. Turn 1 already sent this same message to ${OTHER} for this request. `
      + `This turn is delivering a reminder for the owner, and "${OTHER}" is not the owner. Reminders are delivered to whoever asked: `
      + `write it as your reply (the engine delivers it to the owner by the dashboard chat), or send to the owner's own address. `
      + `It should go to "${OTHER}" only if the owner explicitly asked for this reminder to be delivered there. `
      + 'If it should go as it is, repeat the exact same call now and it will go.');
    expect(textOnTurnTwo(OTHER, seen)).toBeNull();
  });

  it('a text to the owner with no reason to hold it goes at once', () => {
    expect(textOnTurnTwo(OWNER, new Set())).toBeNull();
  });
});
