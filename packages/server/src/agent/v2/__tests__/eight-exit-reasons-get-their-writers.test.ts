// The reason a turn ended: the first engine cut latched wins, a thrown error is classified in a stated order, the
// column and the telemetry admit each reason, and a dead process's open turns close as `terminated`.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t93-census', 'dojo.db'),
  };
});

import { runMigrations } from '../../../db/migrations.js';
import { classifyThrownCut, latchEngineCut } from '../engine-exit.js';
import { initState, type AgentTurnState } from '../state.js';
import { markTurnsTerminated } from '../turn-record.js';
import { stoppedAgents } from '../../shared-state.js';
import { AgentError } from '../../errors.js';
import { DECLARED_PATIENCE_EXCEEDED_CODE, STREAM_IDLE_TIMEOUT_CODE } from '../../stream-patience.js';
import { STREAM_FIRST_CHUNK_TIMEOUT_ERROR, STREAM_IDLE_TIMEOUT_ERROR } from '../../model.js';
import { UNRECOGNISED } from '../../../report/telemetry-whitelist.js';
import { buildTelemetry, type TelemetrySources } from '../../../report/telemetry-build.js';

let state: AgentTurnState;

beforeEach(() => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  state = initState({
    agentId: 'agent-under-test', contextWindow: 200_000, isAutoRouted: false,
    configuredModelId: 'model-1', turnNumber: 7, triggeredByIMessage: false,
    triggeredByA2AReplyIntent: null, lastUserMessageContent: null, lastUserMessageId: null,
    inboundChannel: null, inboundContext: null,
  });
});

afterEach(() => {
  stoppedAgents.clear();
  mockDb.current?.close();
  mockDb.current = null;
});

// ════════════════════════════════════════════════════════════════════════════════════════
// §3 — THE CARRIER AND THE CLASSIFIER (the precedence, decided and driven)
// ════════════════════════════════════════════════════════════════════════════════════════

describe('§3 first writer wins, and the throw is classified in a stated order', () => {
  it('a latch stands against a later one — the site that ENDED the turn names it', () => {
    const first = latchEngineCut(state, 'stop');
    expect(first.engineCutExit).toBe('stop');
    expect(latchEngineCut(first, 'provider_error').engineCutExit).toBe('stop');
    expect(latchEngineCut(latchEngineCut(first, 'abort'), 'budget').engineCutExit).toBe('stop');
  });

  it('an ordinary turn latches nothing', () => {
    expect(state.engineCutExit).toBeNull();
    expect(state.repeatRefusedThisTurn).toBe(false);
  });

  it('PRECEDENCE: a stop during a stream idle is `stop`, not `stream_idle`', () => {
    const idle = new AgentError(`${STREAM_IDLE_TIMEOUT_ERROR}: nothing for 60s`, 'a', {
      code: STREAM_IDLE_TIMEOUT_CODE,
    });
    expect(classifyThrownCut(idle, 'a'), 'with no stop standing it is the watchdog').toBe('stream_idle');
    stoppedAgents.add('a');
    expect(
      classifyThrownCut(idle, 'a'),
      'the owner pressed the button; the stall is how the button was felt',
    ).toBe('stop');
  });

  it('PRECEDENCE: a provider failure after a stop is `stop`', () => {
    const err = new AgentError('API error 402: {"message":"Insufficient Balance"}', 'a');
    expect(classifyThrownCut(err, 'a')).toBe('provider_error');
    stoppedAgents.add('a');
    expect(classifyThrownCut(err, 'a')).toBe('stop');
  });

  it('the watchdog is recognised by its CODE and by its PHRASE — the throw sites differ', () => {
    expect(classifyThrownCut(new AgentError('x', 'a', { code: STREAM_IDLE_TIMEOUT_CODE }), 'a')).toBe('stream_idle');
    expect(classifyThrownCut(new Error(`${STREAM_IDLE_TIMEOUT_ERROR}: the stream ended on the watchdog's abort`), 'a'))
      .toBe('stream_idle');
    expect(classifyThrownCut(new Error(`${STREAM_FIRST_CHUNK_TIMEOUT_ERROR}: 90s and no token`), 'a'))
      .toBe('stream_idle');
    // A declared-patience exhaustion is the same watchdog one bound earlier — never the
    // provider's fault, which is what `provider_error` would say.
    expect(classifyThrownCut(new AgentError('declared bound exceeded', 'a', { code: DECLARED_PATIENCE_EXCEEDED_CODE }), 'a'))
      .toBe('stream_idle');
  });

  it('an abort that is not the stop door and not the watchdog is `abort`', () => {
    const dom = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    expect(classifyThrownCut(dom, 'a')).toBe('abort');
    const sdk = Object.assign(new Error('Request was aborted.'), { name: 'APIUserAbortError' });
    expect(classifyThrownCut(sdk, 'a')).toBe('abort');
    expect(classifyThrownCut(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }), 'a')).toBe('abort');
  });

  it('a provider VERDICT is `provider_error`; a bug in this engine is left `unknown`', () => {
    expect(classifyThrownCut(new AgentError('API error 429: rate_limit_error', 'a'), 'a')).toBe('provider_error');
    expect(classifyThrownCut(new AgentError('API error 500: internal server error', 'a'), 'a')).toBe('provider_error');
    // The refusal that keeps `unknown` meaning what `markTurnDied`'s docstring says it means.
    expect(
      classifyThrownCut(new TypeError('cannot read properties of undefined'), 'a'),
      'naming a cause we did not observe is the failure this project keeps finding',
    ).toBeNull();
    expect(classifyThrownCut(new Error('assembly validation failed'), 'a')).toBeNull();
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════
// §4 — THE DB CHECK AND THE TELEMETRY ENUM (D4: the consequences, handled and proven)
// ════════════════════════════════════════════════════════════════════════════════════════

describe('§4 the column and the telemetry enum admit exactly what the enum declares', () => {
  const ALL_EIGHT = ['stop', 'preempt', 'abort', 'terminated', 'budget', 'provider_error',
    'stream_idle', 'identical_call'] as const;

  it('each of the eight INSERTs, and a word outside the enum is refused', () => {
    const db = mockDb.current!;
    db.prepare("INSERT INTO agents (id, name, status) VALUES ('a', 'A', 'idle')").run();
    const insert = (turn: number, reason: string): void => {
      db.prepare(
        `INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered)
         VALUES ('a', ?, datetime('now'), datetime('now'), ?, 0)`,
      ).run(turn, reason);
    };
    ALL_EIGHT.forEach((r, i) => { expect(() => insert(100 + i, r), r).not.toThrow(); });
    // Both ways: the CHECK is real, so a word nobody declared cannot be written.
    expect(() => insert(999, 'cancelled_by_the_weather')).toThrow(/CHECK/);
  });

  it('each new value survives the telemetry build instead of coercing to <unrecognised>', () => {
    const sources: TelemetrySources = {
      reportId: 'r-1', createdAt: '2026-10-05 00:00:00', signature: 'sig', lane: 'dashboard',
      platformVersion: '3.3.0', osPlatform: 'darwin', nodeMajor: 22,
      windowMinutes: 10, windowTurns: ALL_EIGHT.length, windowTruncated: false,
      turns: ALL_EIGHT.map((reason) => ({
        kind: 'user', subjectKind: 'conv', lane: null, exitReason: reason,
        answered: false, effectfulCalls: 0, durationMs: 1000,
      })),
      calls: [], toolCalls: [], work: [],
      settings: {} as TelemetrySources['settings'],
    };
    // `emit()` keys the record by the whitelist LEAF, so the field is `exit_reason`; a value
    // the enum did not admit would come back as the `<unrecognised>` sentinel instead.
    const turns = buildTelemetry(sources).turns as Array<Record<string, unknown>>;
    expect(turns.map((t) => t.exit_reason)).toEqual([...ALL_EIGHT]);
    expect(turns.map((t) => t.exit_reason)).not.toContain(UNRECOGNISED);
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════
// §5 — THE REAPER'S WRITE, DRIVEN
// ════════════════════════════════════════════════════════════════════════════════════════

describe('§5 a dead process\'s abandoned turn rows are closed as `terminated`', () => {
  const openTurn = (turn: number): void => {
    mockDb.current!.prepare(
      `INSERT INTO turns (agent_id, turn_number, started_at, answered) VALUES ('a', ?, datetime('now'), 0)`,
    ).run(turn);
  };

  beforeEach(() => {
    mockDb.current!.prepare("INSERT INTO agents (id, name, status) VALUES ('a', 'A', 'working')").run();
    mockDb.current!.prepare("INSERT INTO agents (id, name, status) VALUES ('b', 'B', 'working')").run();
  });

  it('every open row for the reaped agent closes, and nobody else\'s does', () => {
    openTurn(1); openTurn(2);
    mockDb.current!.prepare(
      `INSERT INTO turns (agent_id, turn_number, started_at, answered) VALUES ('b', 1, datetime('now'), 0)`,
    ).run();
    expect(markTurnsTerminated('a')).toBe(2);
    const rows = mockDb.current!.prepare(
      'SELECT agent_id, turn_number, exit_reason, ended_at FROM turns ORDER BY agent_id, turn_number',
    ).all() as Array<{ agent_id: string; exit_reason: string | null; ended_at: string | null }>;
    expect(rows.filter((r) => r.agent_id === 'a').map((r) => r.exit_reason)).toEqual(['terminated', 'terminated']);
    expect(rows.filter((r) => r.agent_id === 'a').every((r) => r.ended_at !== null)).toBe(true);
    expect(rows.find((r) => r.agent_id === 'b')!.exit_reason, 'another agent\'s live turn was closed').toBeNull();
  });

  it('a turn that already finalized is left exactly as it stands', () => {
    mockDb.current!.prepare(
      `INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered)
       VALUES ('a', 1, datetime('now'), datetime('now'), 'answered', 1)`,
    ).run();
    expect(markTurnsTerminated('a')).toBe(0);
    expect((mockDb.current!.prepare(
      'SELECT exit_reason, answered FROM turns WHERE agent_id = ? AND turn_number = 1',
    ).get('a') as { exit_reason: string; answered: number })).toEqual({ exit_reason: 'answered', answered: 1 });
  });

  it('a sweep with nothing to close says zero rather than guessing', () => {
    expect(markTurnsTerminated('a')).toBe(0);
  });
});
