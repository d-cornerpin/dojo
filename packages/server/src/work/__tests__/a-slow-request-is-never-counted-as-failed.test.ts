// Time is never a failure: turns that parked their job, waited for a provider's limit, met the spending stop or made room
// for a person, and restarts by the Dojo itself, never add up to a failure line, however many there are.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { restartDojo } from '../../gateway/routes/system.js';
import { stampOnDisk, writeBootStamp } from '../../boot-stamp.js';
import { freshReplyDb, testDb, AGENT, PERSON, T0 } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { textFrom } from '../../agent/v2/__tests__/helpers/parked-agent.js';
import { reconcileOrphanedClaims } from '../orphaned-claims.js';
import { askOf, countsOf, servedBy } from './helpers/a-request-handed-back.js';
import { failureLines, turnsEnd } from './helpers/a-request-given-up.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 });
  freshReplyDb(runMigrations);
  textFrom('m-1', PERSON, { relation: 'known_contact' });
});

describe('a slow request is never counted as failed', () => {
  it.each([
    ['a long job that parks at each checkpoint', 'iteration_cap', { parkedTask: 'job-1' }],
    ['a wait for a provider\'s limit', 'provider_error', { retryAt: T0 + 3_600_000 }],
    ['the spending stop', 'budget', {}],
    ['a person who writes in between', 'preempt', {}],
  ] as const)('%s, twenty times', (_name, exit, end) => {
    turnsEnd('m-1', 1, 20, exit, end);
    expect(askOf('m-1').state).toBe('open');
    expect(countsOf('m-1')).toEqual({ silence: 0, engine: 0 });
    expect(failureLines()).toEqual([]);
  });

  /** The Dojo starts, a turn takes the request up, `stop` ends the process, and the next start hands the request back. */
  function stoppedInItsTurn(turn: number, stop: () => void): void {
    writeBootStamp();
    servedBy('m-1', turn);
    testDb().prepare("INSERT INTO turns (agent_id, turn_number, started_at, answered) VALUES (?, ?, datetime('now'), 0)").run(AGENT, turn);
    stop();
    reconcileOrphanedClaims({ ownRestart: stampOnDisk().restartedAt !== undefined });
  }

  it('twenty restarts by the Dojo itself in the middle of its turn', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    for (let turn = 1; turn <= 20; turn++) {
      stoppedInItsTurn(turn, () => { restartDojo('the owner asked'); vi.advanceTimersByTime(300); });
      expect(askOf('m-1').state).toBe('open');
    }
    expect(exit).toHaveBeenCalledTimes(20);
    exit.mockRestore();
    expect(countsOf('m-1')).toEqual({ silence: 0, engine: 0 });
    expect(failureLines()).toEqual([]);
  });

  it('a request whose own turn stops the Dojo each time stands down at the bound, and that is told', () => {
    for (let turn = 1; turn <= 5; turn++) {
      stoppedInItsTurn(turn, () => {});   // a stop from outside the Dojo's own code, a command of the turn too, leaves no mark
      expect(askOf('m-1').state).toBe('open');
    }
    stoppedInItsTurn(6, () => {});
    expect(askOf('m-1').state).toBe('blocked');
    expect(failureLines()).toHaveLength(1);
  });
});
