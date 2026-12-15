// A due turn that died after acting must not bring its promise back: the next wake would repeat the effect the dead
// turn already made. The boot reconciliation ends the promise's time and leaves the row open work; a dead turn that
// acted none of its calls, and a turn that ended alive, keep the time.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { reconcileOrphanedClaims } from '../../../work/orphaned-claims.js';
import { insertEngineEventIfAbsent } from '../../../memory/message-store.js';
import { freshReplyDb, testDb, AGENT } from './helpers/reply-sender.js';
import { turnRow } from './helpers/text-request.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date());
  freshReplyDb(runMigrations);
});

const PROMISE = 'cmt:due';

/** The state the boot finds: an open promise past its time, whose due event turn 5 took up and ended normally. */
function promiseDueByTurn5(): void {
  const at = Date.now() - 60_000;
  testDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes,
      closes_thread, title, opened_at, updated_at, next_attempt_at, closed_at)
    VALUES (?, 'commitment', ?, 'owner', 'none', 'none', 'open', 'promise', 0, 0, 'call the roofer back', ?, ?, ?, NULL)`)
    .run(PROMISE, AGENT, at, at, at);
  const ev = insertEngineEventIfAbsent({
    agentId: AGENT, content: '[SOURCE: PROMISE DUE] call the roofer back', originIntent: 'promise_due',
    work: { taskId: PROMISE, runId: null, rootKind: null, rootId: null },
  })!;
  testDb().prepare('UPDATE messages SET served_by_turn = 5 WHERE seq = ?').run(ev.seq);
  turnRow(5);
}

/** The sweep's verdict on that turn: closed `terminated`, with the effects it had already made. */
function turnFiveDied(effectful: number): void {
  testDb().prepare("UPDATE turns SET exit_reason = 'terminated', effectful_calls = ? WHERE agent_id = ? AND turn_number = 5")
    .run(effectful, AGENT);
}

const promiseRow = (): { state: string; next_attempt_at: number | null } =>
  testDb().prepare('SELECT state, next_attempt_at FROM work WHERE id = ?').get(PROMISE) as
    { state: string; next_attempt_at: number | null };

describe('a due promise whose turn died after acting loses its time at boot', () => {
  it('the dead turn acted: the promise stays open work and its time is gone', () => {
    promiseDueByTurn5();
    turnFiveDied(2);

    reconcileOrphanedClaims();

    expect(promiseRow()).toEqual({ state: 'open', next_attempt_at: null });
  });

  it('the dead turn acted none: the time stands, as it did before this turn', () => {
    promiseDueByTurn5();
    const before = promiseRow().next_attempt_at;
    turnFiveDied(0);

    reconcileOrphanedClaims();

    expect(promiseRow()).toEqual({ state: 'open', next_attempt_at: before });
  });

  it('the turn ended alive: the time stands', () => {
    promiseDueByTurn5();
    testDb().prepare('UPDATE turns SET effectful_calls = 2 WHERE agent_id = ? AND turn_number = 5').run(AGENT);
    const before = promiseRow().next_attempt_at;

    reconcileOrphanedClaims();

    expect(promiseRow()).toEqual({ state: 'open', next_attempt_at: before });
  });
});
