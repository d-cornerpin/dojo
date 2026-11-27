// The agent-sdk transport honours declared patience: a declared timeout cuts a stalled query().
// It names the trip with DECLARED_PATIENCE_EXCEEDED_CODE through the real callModel dispatch.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';

// The Claude Agent SDK is scripted module-wide: `mode` flips the generator between answering
// and stalling, and every query() call is recorded so tests can inspect its options.
const agentSdk = vi.hoisted(() => ({
  queryCalls: [] as Array<{ prompt: string; options: Record<string, unknown> }>,
  mode: 'answer' as 'answer' | 'stall' | 'stall-after-content' | 'abort-unrelated',
}));

// Scripted through the suite-wide mock in `vitest.setup.ts`: a per-file package mock gets bypassed,
// which would start the real CLI, so no package-level vi.mock is declared here.
(globalThis as { __scriptedAgentSdk?: unknown }).__scriptedAgentSdk = {
  query: (args: { prompt: string; options: Record<string, unknown> }) => {
    agentSdk.queryCalls.push(args);
    if (agentSdk.mode === 'abort-unrelated') {
      // A genuine SDK failure: neither our patience timer nor the external stop signal caused it.
      return (async function* abortUnrelated() {
        throw new Error('The operation was aborted.');
        // eslint-disable-next-line no-unreachable
        yield undefined as never;
      })();
    }
    if (agentSdk.mode === 'stall' || agentSdk.mode === 'stall-after-content') {
      return (async function* stall() {
        if (agentSdk.mode === 'stall-after-content') {
          // Content yields first, so a later trip reads as a mid-stream idle, not a first-chunk stall.
          yield {
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'Working on it' }], usage: {} },
          };
        }
        await new Promise<void>((resolve, reject) => {
          const controller = args.options.abortController as AbortController | undefined;
          if (!controller) return; // no bound armed: a stall here would hang forever
          if (controller.signal.aborted) { reject(new Error('The operation was aborted.')); return; }
          controller.signal.addEventListener('abort', () => reject(new Error('The operation was aborted.')), { once: true });
        });
        // eslint-disable-next-line no-unreachable
        yield undefined as never; // unreachable: the promise above only rejects
      })();
    }
    return (async function* answer() {
      yield {
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'It is done.' }],
          usage: { input_tokens: 3, output_tokens: 4 },
        },
      };
    })();
  },
};

// `~/.dojo` resolves in exactly one place (`src/home.ts`), so that is what a test redirects.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-t81d-agent-sdk-patience');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t81d-agent-sdk-patience', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { clearSecretsCache } from '../../config/loader.js';
import { callModel, clearClientCache, PRE_DIAL_REFUSAL_PHRASE, type ModelCallResult } from '../model.js';
import { callAnthropicViaSdk, AgentSdkPatienceExceededError } from '../../providers/anthropic-sdk.js';
import {
  DECLARED_PATIENCE_EXCEEDED_CODE, STREAM_IDLE_TIMEOUT_CODE,
  resolveStreamPatience, resolveTransportTimeouts,
} from '../stream-patience.js';
import { AgentError } from '../errors.js';
import { FX, FXID } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

vi.setConfig({ testTimeout: 20_000 });

const FAKE_DOJO = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-t81d-agent-sdk-patience', '.dojo');

// Small scaled pair: 40s at 10 tok/s gives a ~100-token ceiling, so LONG_MESSAGE is oversized.
const SCALED_PATIENCE_MS = 40_000;
const SCALED_THROUGHPUT_TOK_PER_SEC = 10;
const SHORT_MESSAGE = 'Is it done?'; // ~3 estimated tokens, well under the ceiling
const LONG_MESSAGE = 'x'.repeat(2_000); // ~500 estimated tokens, well over the ceiling

/** Seed an agent-sdk provider whose row declares (or does not declare) patience/throughput. */
const seedAgentSdk = (
  firstChunkTimeoutMs: number | null,
  streamIdleTimeoutMs: number | null,
  prefillTokensPerSec: number | null,
): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, auth_type, first_chunk_timeout_ms, stream_idle_timeout_ms, prefill_tokens_per_sec, is_validated, created_at, updated_at)
    VALUES ('claude-sdk', 'Claude Agent SDK', 'anthropic', 'agent-sdk', ?, ?, ?, 1, datetime('now'), datetime('now'))
  `).run(firstChunkTimeoutMs, streamIdleTimeoutMs, prefillTokensPerSec);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-sdk', 'claude-sdk', 'Claude (SDK)', 'sonnet', '["text","tools"]', 200000, 8192, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('${FXID.n4}', '${FX.n4}', 'm-sdk', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

/** Per-sweep fake-time budget: comfortably past the largest derived bound (630s). */
const MAX_ADVANCE_MS = 2_000_000;

/** Real-time give-up budget: the chain runs on the real clock, so fake time alone cannot wait it out. */
const REAL_SETTLE_BUDGET_MS = 30_000;

/** Captured before fake timers install: a real-time wait cannot use the fake clock. */
const realSetTimeout = globalThis.setTimeout;
const waitRealMs = (ms: number): Promise<void> => new Promise<void>((resolve) => { realSetTimeout(resolve, ms); });

/** Advance the fake clock in steps, stopping early once `done` is true: the timer is armed
 *  partway through callModel's chain, so only a later step can find it. */
async function sweepFakeClock(done: () => boolean, totalMs: number, stepMs: number): Promise<void> {
  for (let elapsed = 0; elapsed < totalMs && !done(); elapsed += stepMs) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
}

async function advanceUntilSettled<T>(
  promise: Promise<T>, totalMs = MAX_ADVANCE_MS, stepMs = 1_000, realBudgetMs = REAL_SETTLE_BUDGET_MS,
): Promise<T | unknown> {
  let outcome: { value: T } | { error: unknown } | null = null;
  promise.then((value) => { outcome = { value }; }, (error) => { outcome = { error }; });
  const isSettled = (): boolean => outcome !== null;
  const realStart = vi.getRealSystemTime();
  let realElapsed = 0;
  while (!isSettled()) {
    await sweepFakeClock(isSettled, totalMs, stepMs);
    if (isSettled()) break;
    realElapsed = vi.getRealSystemTime() - realStart;
    if (realElapsed > realBudgetMs) break;
    // The chain is waiting on something the fake clock cannot deliver. Real work needs real time.
    await waitRealMs(5);
  }
  if (outcome === null) {
    throw new Error(
      `promise did not settle after ${realElapsed}ms of REAL time, each pass advancing `
      + `${totalMs}ms of fake time — the chain is genuinely stuck, not merely slow`,
    );
  }
  return 'error' in outcome ? (outcome as { error: unknown }).error : (outcome as { value: T }).value;
}

/** Whether the promise stays unsettled however far the clock is pushed; `dialled` proves the dial. */
async function settlesWithin(
  promise: Promise<unknown>, dialled: () => boolean = () => true,
  totalMs = MAX_ADVANCE_MS, stepMs = 1_000, realBudgetMs = REAL_SETTLE_BUDGET_MS,
): Promise<boolean> {
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  const isSettled = (): boolean => done;
  const realStart = vi.getRealSystemTime();
  for (;;) {
    await sweepFakeClock(isSettled, totalMs, stepMs);
    if (isSettled()) return true;
    if (dialled()) return false;
    if (vi.getRealSystemTime() - realStart > realBudgetMs) return false;
    await waitRealMs(5);
  }
}

/** Real-time poll: the caller needs the dial to have happened before it aborts. */
async function waitUntil(cond: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('condition never became true');
    await new Promise<void>((r) => { setTimeout(r, 5); });
  }
}

const callAgentSdk = (message: string): Promise<ModelCallResult> => callModel({
  agentId: FXID.n4,
  modelId: 'm-sdk',
  messages: [{ role: 'user', content: message }],
  systemPrompt: 'You are Claude.',
  tools: false,
});

beforeEach(() => {
  fs.rmSync(path.join(FAKE_DOJO, 'secrets.yaml'), { force: true });
  clearSecretsCache();
  clearClientCache();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  agentSdk.queryCalls = [];
  agentSdk.mode = 'answer';
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  vi.restoreAllMocks();
});

// `callAnthropicViaSdk` driven directly: a declared timeoutMs cuts a stalled query() and names it.
describe('T81d §A — the mechanism: a declared timeoutMs genuinely cuts a stalled query(), and names it', () => {
  it('RED: a declared timeoutMs aborts a stalled query() instead of hanging forever', async () => {
    agentSdk.mode = 'stall';
    const err = await callAnthropicViaSdk({
      agentId: FXID.n4, apiModelId: 'sonnet', systemPrompt: 'you are claude',
      messages: [{ role: 'user', content: 'hi' }], timeoutMs: 50,
    }).catch((e: unknown) => e);

    // The error TYPE, not just prose: model.ts detects this branch structurally.
    expect(err, 'a stalled call with a declared bound must reject, not hang').toBeInstanceOf(AgentSdkPatienceExceededError);
    expect((err as AgentSdkPatienceExceededError).timeoutMs).toBe(50);
    expect((err as AgentSdkPatienceExceededError).sawAnyContent, 'nothing was ever yielded before the trip').toBe(false);
    expect((err as Error).message).toMatch(/aborted after 50ms/i);
    expect((err as Error).message, 'the cut must be NAMED — not a bare unlabeled abort').toMatch(/declared patience/i);
  });

  it('CONTROL: timeoutMs null/undefined builds no AbortController — byte-preserved for a NULL row', async () => {
    agentSdk.mode = 'answer';
    const result = await callAnthropicViaSdk({
      agentId: FXID.n4, apiModelId: 'sonnet', systemPrompt: 'you are claude',
      messages: [{ role: 'user', content: 'hi' }], timeoutMs: null,
    });
    expect(result.content).toBe('It is done.');
    const call = agentSdk.queryCalls.at(-1)!;
    expect('abortController' in call.options, 'a NULL timeoutMs must not add an abortController key at all').toBe(false);
  });

  it('a genuine answer still streams through unaffected when a timeoutMs IS declared', async () => {
    agentSdk.mode = 'answer';
    const result = await callAnthropicViaSdk({
      agentId: FXID.n4, apiModelId: 'sonnet', systemPrompt: 'you are claude',
      messages: [{ role: 'user', content: 'hi' }], timeoutMs: 60_000,
    });
    expect(result.content).toBe('It is done.');
  });
});

// The real `callModel` path attaches the derived bound (or nothing for a NULL row) to `query()`.
describe('T81d §B — the real dispatch attaches the derived bound, or nothing for a NULL row', () => {
  it('a declared first-chunk bound of 600s passes a real AbortController into query()', async () => {
    // The expected bound is derived here, not hand-computed, so it cannot rubber-stamp the implementation.
    const expected = resolveTransportTimeouts(
      resolveStreamPatience({ firstChunkTimeoutMs: 600_000, streamIdleTimeoutMs: null }),
    )!.bodyTimeoutMs;
    expect(expected).toBe(630_000);

    seedAgentSdk(600_000, null, null); // no throughput declared: the pre-dial gate stays a no-op
    const result = await callAgentSdk(SHORT_MESSAGE);
    expect(result.content).toBe('It is done.');

    const call = agentSdk.queryCalls.at(-1)!;
    expect(call.options.abortController, 'the derived bound must reach query() as a real AbortController').toBeInstanceOf(AbortController);
  });

  it('CONTROL (byte-preservation): a NULL row still streams its answer through, uncut', async () => {
    // The stop signal shares this controller, so its mere presence proves nothing; the derivation is anchored.
    expect(resolveTransportTimeouts(
      resolveStreamPatience({ firstChunkTimeoutMs: null, streamIdleTimeoutMs: null }),
    ), 'a row that declared nothing derives no bound to arm').toBeNull();

    seedAgentSdk(null, null, null);
    const result = await callAgentSdk(SHORT_MESSAGE);
    expect(result.content).toBe('It is done.');

    const call = agentSdk.queryCalls.at(-1)!;
    expect(call.options.abortController?.signal.aborted ?? false,
      'a row that declared nothing must never be cut by this transport').toBe(false);
  });

  // A NULL row is bounded by the standing patience: a stalled call is cut, not left hanging.
  it('a NULL row is bounded by the STANDING patience — a stall IS cut (was: never cut)', async () => {
    // Only a stalled call tells "no timer armed" from "a timer armed and fired".
    agentSdk.mode = 'stall';
    seedAgentSdk(null, null, null);
    vi.useFakeTimers();
    const promise = callAgentSdk(SHORT_MESSAGE);
    promise.catch(() => {}); // avoid an unhandled-rejection warning while time advances
    let settled: boolean;
    try {
      settled = await settlesWithin(promise, () => agentSdk.queryCalls.length >= 1);
    } finally {
      vi.useRealTimers();
    }

    // Non-vacuous: the dial must have happened for the absence of a cut to mean anything.
    expect(agentSdk.queryCalls, 'the transport never dialled — the clause would prove nothing').toHaveLength(1);
    const controller = agentSdk.queryCalls.at(-1)!.options.abortController as AbortController | undefined;
    expect(controller, 'T83 keeps the stop lever reachable even with no patience declared').toBeInstanceOf(AbortController);
    expect(settled, 'a row that declared nothing must still end a call that never answers').toBe(true);
    await promise.catch(() => {});
  });

  it('CONTROL: a declaration the standing 300s transport already covers configures nothing here either', async () => {
    // 200s/120s needs 230s of headroom and the 300s default already covers it, so nothing lifts.
    const patience = resolveStreamPatience({ firstChunkTimeoutMs: 200_000, streamIdleTimeoutMs: 120_000 });
    expect(resolveTransportTimeouts(patience)).toBeNull();

    seedAgentSdk(200_000, 120_000, null);
    await callAgentSdk(SHORT_MESSAGE);
    const call = agentSdk.queryCalls.at(-1)!;
    // The controller also carries the stop signal, so only its unaborted signal means "nothing lifted".
    expect(call.options.abortController?.signal.aborted ?? false).toBe(false);
  });
});

// The pre-dial doomed-request gate (`refuseIfDoomed`) now covers this transport as well.
describe('T81d §C — the pre-dial doomed-request gate now covers the agent-sdk transport too', () => {
  // An agent-sdk row is cloud, so the prefill doom ceiling never arms and the oversized prompt dials.
  it('a cloud row: a declared throughput no longer refuses the oversized prompt; the SDK is queried once', async () => {
    seedAgentSdk(SCALED_PATIENCE_MS, null, SCALED_THROUGHPUT_TOK_PER_SEC);
    const result = await callAgentSdk(LONG_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(agentSdk.queryCalls).toHaveLength(1);
  });

  it('GREEN: the same declared throughput dials a prompt that fits the ceiling', async () => {
    seedAgentSdk(SCALED_PATIENCE_MS, null, SCALED_THROUGHPUT_TOK_PER_SEC);
    const result = await callAgentSdk(SHORT_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(agentSdk.queryCalls).toHaveLength(1);
  });

  it('CONTROL (byte-preservation): NULL throughput dials the SAME oversized prompt exactly as today', async () => {
    seedAgentSdk(SCALED_PATIENCE_MS, null, null);
    const result = await callAgentSdk(LONG_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(agentSdk.queryCalls).toHaveLength(1);
  });
});


/** A low rate: the standing-patience ceiling stays under LONG_MESSAGE, so the guard is what dials. */
const C1_THROUGHPUT_TOK_PER_SEC = 5;

/** An agent-sdk provider with NO declared throughput and a measured reading on the row. */
const seedAgentSdkMeasured = (
  firstChunkTimeoutMs: number | null,
  measuredPrefillTokensPerSec: number | null,
): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, auth_type, first_chunk_timeout_ms, stream_idle_timeout_ms,
                           prefill_tokens_per_sec, measured_prefill_tokens_per_sec, measured_prefill_at,
                           is_validated, created_at, updated_at)
    VALUES ('claude-sdk', 'Claude Agent SDK', 'anthropic', 'agent-sdk', ?, NULL, NULL, ?, datetime('now'), 1, datetime('now'), datetime('now'))
  `).run(firstChunkTimeoutMs, measuredPrefillTokensPerSec);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-sdk', 'claude-sdk', 'Claude (SDK)', 'sonnet', '["text","tools"]', 200000, 8192, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('${FXID.n4}', '${FX.n4}', 'm-sdk', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

describe('fix round 1 §E — the agent-sdk dial site reads the measurement, under C1\'s rule', () => {
  // A cloud row arms nothing from a measured rate either: the oversized prompt dials.
  it('a cloud row: patience declared + a measured rate dials the oversized prompt', async () => {
    seedAgentSdkMeasured(SCALED_PATIENCE_MS, SCALED_THROUGHPUT_TOK_PER_SEC);
    await callAgentSdk(LONG_MESSAGE);
    expect(agentSdk.queryCalls).toHaveLength(1);
  });

  it('⚠ C1: with patience UNDECLARED — which is every agent-sdk row the UI can make — it dials', async () => {
    // At 5 tok/s the standing-90s ceiling is 300 tokens: delete the guard and this turns red.
    seedAgentSdkMeasured(null, C1_THROUGHPUT_TOK_PER_SEC);
    const result = await callAgentSdk(LONG_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(agentSdk.queryCalls).toHaveLength(1);
  });

  it('CONTROL: the same declared patience with no measurement dials as today', async () => {
    seedAgentSdkMeasured(SCALED_PATIENCE_MS, null);
    const result = await callAgentSdk(LONG_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(agentSdk.queryCalls).toHaveLength(1);
  });

  it('GREEN: the same measured rate dials a prompt that fits its ceiling', async () => {
    seedAgentSdkMeasured(SCALED_PATIENCE_MS, SCALED_THROUGHPUT_TOK_PER_SEC);
    const result = await callAgentSdk(SHORT_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(agentSdk.queryCalls).toHaveLength(1);
  });
});

// Drives the real dispatch under fake timers so the derived patience timer genuinely fires.
describe('T81d §D — FIX ROUND: the trip carries DECLARED_PATIENCE_EXCEEDED_CODE through the real dispatch', () => {
  it('RED: a mid-generation patience trip through the REAL callModel dispatch carries DECLARED_PATIENCE_EXCEEDED_CODE', async () => {
    agentSdk.mode = 'stall';
    seedAgentSdk(600_000, null, null); // patience declared, no throughput: the pre-dial gate stays inert
    vi.useFakeTimers();
    const promise = callAgentSdk(SHORT_MESSAGE);
    promise.catch(() => {}); // avoid an unhandled-rejection warning while time advances
    const err = await advanceUntilSettled(promise);
    vi.useRealTimers();

    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code, 'the code must reach callModel\'s boundary, not just the transport\'s own throw').toBe(DECLARED_PATIENCE_EXCEEDED_CODE);
    expect((err as AgentError).retryable, 'a declared-patience exhaustion is never retryable (P3)').toBe(false);
  });

  it('a trip AFTER the model had already started answering falls to the ordinary retryable STREAM_IDLE_TIMEOUT_CODE, not the honest-fail one', async () => {
    // The watchdog reads whether this call saw content, so a post-content stall keeps the ordinary retry.
    agentSdk.mode = 'stall-after-content';
    seedAgentSdk(600_000, null, null);
    vi.useFakeTimers();
    const promise = callAgentSdk(SHORT_MESSAGE);
    promise.catch(() => {});
    const err = await advanceUntilSettled(promise);
    vi.useRealTimers();

    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe(STREAM_IDLE_TIMEOUT_CODE);
    expect((err as AgentError).retryable, 'a genuine mid-stream idle timeout keeps its ordinary retry').toBe(true);
  });

  it('CONTROL: an abort NOT caused by our own patience timer (a genuine SDK failure) keeps today\'s classification', async () => {
    // An SDK failure that only looks like an abort must stay MODEL_CALL_FAILED, never a patience trip.
    agentSdk.mode = 'abort-unrelated';
    seedAgentSdk(600_000, null, null); // patience IS declared: an AbortController is built,
    const err = await callAgentSdk(SHORT_MESSAGE).catch((e: unknown) => e); // but it never fires
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code, 'a genuine SDK failure must not be mistaken for our own timer trip').not.toBe(DECLARED_PATIENCE_EXCEEDED_CODE);
    expect((err as AgentError).code).toBe('MODEL_CALL_FAILED');
  });

  it('THE STOP, BEHAVIOURALLY (fix round 2, review NEW-2): an external abort CUTS the call and carries no patience code', async () => {
    // A real signal on a real in-flight call: settling proves the stop reached query() abortController.
    agentSdk.mode = 'stall';
    seedAgentSdk(600_000, null, null);
    const external = new AbortController();

    const promise = callModel({
      agentId: FXID.n4, modelId: 'm-sdk',
      messages: [{ role: 'user', content: SHORT_MESSAGE }],
      systemPrompt: 'You are Claude.',
      tools: false,
      abortSignal: external.signal,
    });
    promise.catch(() => {});
    await waitUntil(() => agentSdk.queryCalls.length > 0);
    external.abort();

    // 2s is far under the 630s bound declared here, so a settle inside it can only be the stop.
    const outcome = await Promise.race([
      promise.then(() => 'cut' as const, () => 'cut' as const),
      new Promise<'ran-on'>((r) => { setTimeout(() => r('ran-on'), 2_000); }),
    ]);
    expect(outcome, 'the stop never reached query() — the call ran on, which is the audited defect').toBe('cut');
    const err = await promise.catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code, 'a user-requested stop must not be mistaken for our own timer trip')
      .not.toBe(DECLARED_PATIENCE_EXCEEDED_CODE);
    expect((err as Error).message, 'nor may it be NAMED as one').not.toMatch(/declared patience/i);
    expect(agentSdk.queryCalls.at(-1)!.options.abortController?.signal.aborted,
      'the signal the SDK was handed is the one the stop aborted').toBe(true);
  });
});

afterAll(() => { (globalThis as { __scriptedAgentSdk?: unknown }).__scriptedAgentSdk = undefined; });
