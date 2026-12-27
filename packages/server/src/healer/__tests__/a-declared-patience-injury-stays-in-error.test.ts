// An agent whose provider could not serve it inside its declared patience stays in error: the engine does not send the
// same request again. The Healer is told, with the prompt size and the patience. After a fault that may pass, the agent
// goes back to idle once the injury was told, and the engine wakes nothing by itself: the request's own waits do.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t81a-injury-test', 'dojo.db'),
  };
});

const handleMessage = vi.fn(async () => undefined);
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({
    handleMessage,
  }),
}));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
const { deliverA2AMessage } = vi.hoisted(() => ({ deliverA2AMessage: vi.fn(async () => ({ delivered: true })) }));
vi.mock('../../agent/a2a-transport.js', () => ({ deliverA2AMessage }));

import { runMigrations } from '../../db/migrations.js';
import { onAgentInjured, onAgentRecovered } from '../injury-recovery.js';
import { DECLARED_PATIENCE_EXCEEDED_CODE } from '../../agent/stream-patience.js';

const AGENT = 'courier';
const HEALER = 'healer';

function seed(db: Database.Database): void {
  db.prepare(
    `INSERT INTO agents (id, name, status) VALUES (?, 'Courier', 'error'), (?, 'Healer', 'idle')`,
  ).run(AGENT, HEALER);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', ?)").run(HEALER);
}

// A realistic (but not code-constant — this is a TEST FIXTURE) shape of what `model.ts`'s
// `declaredPatienceClause` actually produces, so this file exercises the same string the throw
// site really builds rather than an invented one.
const PATIENCE_MSG =
  'model first-chunk timeout: no data from provider for too long (elapsed 300123ms; ' +
  '~92000 estimated prompt tokens against a declared 300000ms first-chunk patience)';

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  seed(db);
  onAgentRecovered(AGENT);   // what was told of an earlier case
  handleMessage.mockClear();
  deliverA2AMessage.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

const status = (): string => (mockDb.current!.prepare('SELECT status FROM agents WHERE id = ?').get(AGENT) as { status: string }).status;

describe('a declared-patience exhaustion stays in error', () => {
  it('the agent stays in error when the injury carries the declared-patience code', async () => {
    vi.useFakeTimers();
    onAgentInjured(AGENT, PATIENCE_MSG, DECLARED_PATIENCE_EXCEEDED_CODE);
    await vi.advanceTimersByTimeAsync(6_000);   // past the grace period
    expect(status()).toBe('error');
    expect(handleMessage).not.toHaveBeenCalled();
  });

  it('the SAME detection survives on the message text alone — a restart carries no code', async () => {
    // `rehydrateInjuredAgents` calls this with only `agents.last_error`, a persisted STRING,
    // after a crash loses every in-memory timer. The code argument is omitted here on
    // purpose — this is the path that must survive a restart.
    vi.useFakeTimers();
    onAgentInjured(AGENT, PATIENCE_MSG);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(status()).toBe('error');
    expect(handleMessage).not.toHaveBeenCalled();
  });

  it('a pre-dial refusal phrase alone (no code) ALSO classifies to the honest-fail class on a restart', async () => {
    // `refuseIfDoomed` (`agent/model.ts`) throws an `AgentError` carrying
    // `PRE_DIAL_REFUSAL_PHRASE` ('refused before any network dial') in its message and
    // `DECLARED_PATIENCE_EXCEEDED_CODE` as its code — but `rehydrateInjuredAgents` only has the
    // persisted `agents.last_error` STRING after a restart, no code, exactly like the
    // first-chunk-timeout case above. This is the fixture shape that string really has (the
    // literal `refuseIfDoomed` throw site builds).
    const REFUSAL_MSG =
      'refused before any network dial: ~9999 estimated prompt tokens exceeds the ~100-token '
      + "ceiling this provider's declared 10 tok/s prefill throughput can cover inside its "
      + 'declared 40000ms first-chunk patience. Compact the conversation to shrink the prompt, '
      + "or raise this provider's declared patience or prefill throughput.";
    vi.useFakeTimers();
    onAgentInjured(AGENT, REFUSAL_MSG);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(status()).toBe('error');
    expect(handleMessage).not.toHaveBeenCalled();
  });

  it('still notifies the Healer — this is a different TREATMENT, not a silence', async () => {
    vi.useFakeTimers();
    onAgentInjured(AGENT, PATIENCE_MSG, DECLARED_PATIENCE_EXCEEDED_CODE);
    await vi.advanceTimersByTimeAsync(10_000); // past the 5s non-transient grace period too
    expect(deliverA2AMessage).toHaveBeenCalledTimes(1);
  });

  it('the note the Healer reads names the prompt size and the declared patience', async () => {
    vi.useFakeTimers();
    onAgentInjured(AGENT, PATIENCE_MSG, DECLARED_PATIENCE_EXCEEDED_CODE);
    await vi.advanceTimersByTimeAsync(10_000);
    const call = deliverA2AMessage.mock.calls.at(-1) as [{ payload: string }] | undefined;
    expect(call).toBeDefined();
    const payload = call![0].payload;
    expect(payload).toContain('92000 estimated prompt tokens');
    expect(payload).toContain('300000ms first-chunk patience');
  });

  for (const [what, message, code] of [
    ['a dropped connection', 'fetch failed: ECONNRESET', undefined],
    ['a stream that went idle', 'model stream idle timeout: no data from provider for too long (elapsed 300ms)', 'stream_idle_timeout'],
  ] as const) {
    it(`${what}: back to idle after the grace period, and the engine wakes nothing`, async () => {
      vi.useFakeTimers();
      onAgentInjured(AGENT, message, code);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(deliverA2AMessage).toHaveBeenCalledTimes(1);
      expect(status()).toBe('idle');
      expect(handleMessage).not.toHaveBeenCalled();
    });
  }
});
