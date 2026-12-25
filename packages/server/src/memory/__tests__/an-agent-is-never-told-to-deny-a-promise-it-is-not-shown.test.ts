// An agent owing more than the snapshot shows is not told the rest is not owed, and its board list names them all.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));

import { runMigrations } from '../../db/migrations.js';
import { renderRecallLane } from '../recall-lane.js';
import { trackerListActive } from '../../tracker/tools.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';

const AGENT = 'owing-agent';

/** Commitment 0 is the oldest. */
function owe(count: number): void {
  for (let i = 0; i < count; i++) {
    const at = Date.now() - (count - i) * 60_000;
    mockDb.current!.prepare(
      `INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id, state, intent, wakes,
                         closes_thread, title, opened_at, updated_at, provenance)
       VALUES (?, 'commitment', ?, 'agent', ?, 'commitment', ?, 'open', 'commitment', 0, 0, ?, ?, ?, 'live')`,
    ).run(`cmt:00000000000${i}`, AGENT, AGENT, `turn:${i}`, `Promise number ${i}`, at, at);
  }
}

const block = (): string => (renderRecallLane({
  agentId: AGENT, includeVault: true, excludeIds: new Set(), msgHits: [], alreadyAnsweredAskIds: new Set(),
  vaultHits: [{ id: 'v-old', type: 'note', content: 'I promised the oldest thing (cmt:000000000000).' }],
})?.messages ?? []).map((m) => m.content as string).join('\n');

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Owing', 'idle', '1970-01-01')").run(AGENT);
});

describe('an agent owing more than it is shown', () => {
  it('is told not to deny one, and keeps the recalled memory of a hidden one', () => {
    owe(7);
    const text = block();
    expect(text).not.toContain('Anything not listed here is not owed');
    expect(text).toContain('do not tell anyone a promise was never made');
    expect(text).toContain('I promised the oldest thing');
  });

  it('is brought no promise from elsewhere on a turn kept to one conversation', () => {
    owe(3);
    openTurnContext(AGENT).keptTo = 'conv-other';
    const text = block();
    endTurnContext(AGENT);
    expect(text).not.toContain('I promised the oldest thing');
    expect(text).toContain('do not tell anyone a promise was never made');
  });

  it('finds every title, the oldest too, in its board list', () => {
    owe(7);
    expect(trackerListActive(AGENT, {})).toContain('Promise number 0');
  });

  it('is still told the list is all when it is all', () => {
    owe(6);
    expect(block()).toContain('Anything not listed here is not owed');
  });
});
