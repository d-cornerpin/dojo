// The Ollama /api/chat call obeys the patience its provider row declares: per-phase
// watchdog bounds, an attached dispatcher clock, and a pre-dial refusal when doomed.
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';
import { Agent } from 'undici';
import type { AddressInfo } from 'node:net';

// A real Agent subclass records its options and connects, so wiring is observed, not inferred.
interface AgentBuild { options: { headersTimeout?: number; bodyTimeout?: number }; connects: () => number }
const built = vi.hoisted(() => ({ agents: [] as AgentBuild[] }));

vi.mock('undici', async (orig) => {
  const real = await orig<typeof import('undici')>();
  class RecordingAgent extends real.Agent {
    constructor(options: ConstructorParameters<typeof real.Agent>[0]) {
      super(options);
      let connects = 0;
      this.on('connect', () => { connects += 1; });
      built.agents.push({ options: (options ?? {}) as AgentBuild['options'], connects: () => connects });
    }
  }
  return { ...real, Agent: RecordingAgent };
});

// The dir is computed inside the factory, which runs before this module's bindings initialise.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-t79e-ollama-patience');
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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t79e-ollama-patience', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { setLogBroadcast } from '../../logger.js';
import { clearSecretsCache } from '../../config/loader.js';
import {
  callModel, clearClientCache, streamTripBound, makeStreamWatchdog,
  STREAM_IDLE_TIMEOUT_ERROR, STREAM_FIRST_CHUNK_TIMEOUT_ERROR,
  type ModelCallResult, type StreamWatchdog,
} from '../model.js';
import {
  resolveStreamPatience, resolveTransportTimeouts, TRANSPORT_DEFAULT_TIMEOUT_MS,
  STREAM_FIRST_CHUNK_TIMEOUT_MS,
  DECLARED_PATIENCE_EXCEEDED_CODE, STREAM_IDLE_TIMEOUT_CODE,
  type StreamPatience,
} from '../stream-patience.js';
import { AgentError } from '../errors.js';
import { FX, FXID } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

vi.setConfig({ testTimeout: 20_000 });

const FAKE_DOJO = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-t79e-ollama-patience', '.dojo');

const behaviour: {
  preFirstChunkMs: number;
  mode: 'answer' | 'hold' | 'content-then-hold' | 'error500' | 'drip';
  dripCount: number;
  dripGapMs: number;
} = { preFirstChunkMs: 0, mode: 'answer', dripCount: 16, dripGapMs: 150 };

let server: http.Server;
let stubUrl = '';
// Counts stub dials, so a test can prove a refusal never reached the wire.
let ollamaRequests = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (!req.url?.startsWith('/api/chat')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    ollamaRequests += 1;
    req.on('data', () => {});
    req.on('end', () => {
      if (behaviour.mode === 'error500') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.flushHeaders(); // headers out at once, so a later stall reads as a body gap
      if (behaviour.mode === 'hold') return; // headers only: a first-chunk stall
      if (behaviour.mode === 'content-then-hold') {
        res.write(`${JSON.stringify({ message: { role: 'assistant', content: 'Working on it' } })}\n`);
        return; // one chunk then silence: an idle stall after content
      }
      if (behaviour.mode === 'drip') {
        let sent = 0;
        const tick = (): void => {
          // The client may have cut us; stop the chain rather than writing into a dead socket.
          if (res.writableEnded || res.destroyed) return;
          if (sent < behaviour.dripCount) {
            res.write(`${JSON.stringify({ message: { role: 'assistant', content: `tok${sent} ` } })}\n`);
            sent += 1;
            setTimeout(tick, behaviour.dripGapMs);
            return;
          }
          res.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 11, eval_count: sent })}\n`);
        };
        setTimeout(tick, behaviour.dripGapMs);
        return;
      }
      const write = (): void => {
        if (res.writableEnded || res.destroyed) return; // the client may have already aborted
        res.write(`${JSON.stringify({ message: { role: 'assistant', content: 'It is done.' } })}\n`);
        res.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 11, eval_count: 4 })}\n`);
      };
      if (behaviour.preFirstChunkMs > 0) setTimeout(write, behaviour.preFirstChunkMs);
      else write();
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
});

// Write a provider + model pair whose row declares (or does not declare) its patience.
const seedProvider = (firstChunkMs: number | null, idleMs: number | null): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, first_chunk_timeout_ms, stream_idle_timeout_ms, is_validated, created_at, updated_at)
    VALUES ('local-ollama', 'Local Ollama', 'ollama', ?, 'none', ?, ?, 1, datetime('now'), datetime('now'))
  `).run(stubUrl, firstChunkMs, idleMs);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-ollama', 'local-ollama', 'Local DS4', 'ds4-local', '["text","tools"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('${FXID.n4}', '${FX.n4}', 'm-ollama', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

const call = (): Promise<ModelCallResult> => callModel({
  agentId: FXID.n4,
  modelId: 'm-ollama',
  messages: [{ role: 'user', content: 'Is it done?' }],
  systemPrompt: 'You are a local model.',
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
  ollamaRequests = 0;
  behaviour.preFirstChunkMs = 0;
  behaviour.mode = 'answer';
  behaviour.dripCount = 16;
  behaviour.dripGapMs = 150;
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  setLogBroadcast(() => {}); // the log-line test installs one; nothing else wants it
  vi.restoreAllMocks();
});

// A call that streams its chunks back, for the cases that need to watch content arrive.
const streamingCall = (
  onChunk: (c: string) => void,
  abortSignal?: AbortSignal,
): Promise<ModelCallResult> => callModel({
  agentId: FXID.n4,
  modelId: 'm-ollama',
  messages: [{ role: 'user', content: 'Is it done?' }],
  systemPrompt: 'You are a local model.',
  tools: false,
  onChunk,
  ...(abortSignal ? { abortSignal } : {}),
});

const waitUntil = async (check: () => boolean, timeoutMs = 4_000): Promise<void> => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition never became true within timeoutMs');
    await new Promise(r => setTimeout(r, 10));
  }
};

// Proves an attached dispatcher's own clock governs a fetch, whatever AbortSignal rides along.
describe('T79e §A — the mechanism: the ATTACHED dispatcher governs, not the AbortSignal', () => {
  const STALL_MS = 2_000;

  it('RED: a short dispatcher kills a stall a much larger AbortSignal would have permitted', async () => {
    behaviour.preFirstChunkMs = STALL_MS;
    const smallAgent = new Agent({ headersTimeout: 400, bodyTimeout: 400 });
    // try/catch not .then(ok, fail): fetch fulfils on headers, and the body read is what trips.
    let err: (Error & { code?: string; cause?: { code?: string } }) | null = null;
    try {
      const r = await fetch(`${stubUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        // 30s cannot fire during a 2s stall, so only the attached Agent can cut this call.
        signal: AbortSignal.timeout(30_000),
        dispatcher: smallAgent,
      } as RequestInit);
      await r.text();
    } catch (e) {
      err = e as typeof err;
    }

    expect(err).not.toBeNull();
    const code = err!.code ?? err!.cause?.code;
    expect(code).toBe('UND_ERR_BODY_TIMEOUT');
  });

  it('GREEN: the SAME stall survives when the attached dispatcher is sized to match', async () => {
    behaviour.preFirstChunkMs = STALL_MS;
    const matchedAgent = new Agent({ headersTimeout: STALL_MS + 3_000, bodyTimeout: STALL_MS + 3_000 });
    const response = await fetch(`${stubUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(30_000),
      dispatcher: matchedAgent,
    } as RequestInit);
    const text = await response.text();
    expect(text).toContain('It is done.');
  });
});

// Proves the real call attaches the Agent its row's timeouts derive, or none for a NULL row.
describe('T79e §B — the real call attaches the derived dispatcher, or none for a NULL row', () => {
  it('a declared row\'s fetch is carried by an Agent built with the derived clock', async () => {
    const before = built.agents.length;
    // Both bounds land on 930_000, a clock no other test here declares, so the cache cannot answer.
    seedProvider(900_000, null);
    const result = await call();
    expect(result.content).toBe('It is done.');

    expect(built.agents.length).toBe(before + 1);
    const agent = built.agents[before];
    expect(agent.options).toEqual({ headersTimeout: 930_000, bodyTimeout: 930_000 });
    // A built Agent proves nothing unless the request rode it: this counts its connect events.
    expect(agent.connects()).toBeGreaterThanOrEqual(1);
  });

  it('CONTROL: a NULL row attaches no dispatcher at all — the call rides the global default', async () => {
    // Anchor on the row first: "no Agent built" must be about the row, not about run order.
    expect(resolveTransportTimeouts(resolveStreamPatience(null)), 'a NULL row has nothing to lift').toBeNull();
    const before = built.agents.length;
    seedProvider(null, null);
    const result = await call();
    expect(result.content).toBe('It is done.');
    // No Agent constructed means no dispatcher key reached fetch: the call rode the global one.
    expect(built.agents.length).toBe(before);
  });
});

// Proves a healthy stream outlives any total-duration ceiling: gaps, not length, are the bound.
describe('T83b §C — a healthy stream is governed by its gaps, never by its length', () => {
  it('RED (the nightly failure): a steady stream runs far past the bound and is NOT killed', async () => {
    behaviour.mode = 'drip';
    behaviour.dripCount = 16;
    behaviour.dripGapMs = 150;

    // Bounds far shorter than the call's total length: only a per-chunk watchdog can finish it.
    seedProvider(500, 500);

    const t0 = Date.now();
    const result = await call();
    const elapsed = Date.now() - t0;

    expect(result.content).toContain('tok0');
    expect(result.content, 'the LAST chunk arrived too — the stream was not truncated').toContain('tok15');
    expect(result.outputTokens).toBe(16);
    expect(elapsed, 'the call outlived its own bound several times over, which is the point')
      .toBeGreaterThan(1_500);
  });

  it('CONTROL: the bound is still a bound — a GAP that outlives it cuts the same stream', async () => {
    // Same drip with the gap moved outside the idle bound: the bound is still enforced.
    behaviour.mode = 'drip';
    behaviour.dripCount = 16;
    behaviour.dripGapMs = 900;
    seedProvider(2_000, 400);

    const err = await call().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe(STREAM_IDLE_TIMEOUT_CODE);
  });
});

// Proves the two phases die on their own bound and each keeps its own error identity.
describe('T83b §E — the first-chunk bound and the idle bound are told apart honestly', () => {
  it('a stall BEFORE any content dies at the FIRST-CHUNK bound, with the first-chunk identity', async () => {
    behaviour.mode = 'hold';
    seedProvider(600, 15_000); // idle is 25x first-chunk: only one of them can be governing

    const t0 = Date.now();
    const err = await call().catch((e: unknown) => e);
    const elapsed = Date.now() - t0;

    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe(DECLARED_PATIENCE_EXCEEDED_CODE);
    expect((err as AgentError).retryable, 'a declared-patience exhaustion is never retryable (P3)').toBe(false);
    expect((err as AgentError).message).toContain(STREAM_FIRST_CHUNK_TIMEOUT_ERROR);
    // The prompt-size clause belongs only to a genuine first-chunk trip.
    expect((err as AgentError).message).toMatch(/estimated prompt tokens against a declared 600ms first-chunk patience/);
    expect(elapsed, 'it died on the 600ms bound, not the 15s one').toBeLessThan(6_000);
  });

  it('a stall AFTER content dies at the IDLE bound, with the idle identity and its ordinary retry', async () => {
    behaviour.mode = 'content-then-hold';
    seedProvider(15_000, 600); // the mirror image of the case above

    const t0 = Date.now();
    const err = await call().catch((e: unknown) => e);
    const elapsed = Date.now() - t0;

    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe(STREAM_IDLE_TIMEOUT_CODE);
    expect((err as AgentError).retryable, 'a genuine mid-stream idle timeout keeps its ordinary retry (T81a)').toBe(true);
    expect((err as AgentError).message).toContain(STREAM_IDLE_TIMEOUT_ERROR);
    // A stall after content says nothing about prompt size, so the message must not guess.
    expect((err as AgentError).message).not.toMatch(/estimated prompt tokens/);
    expect(elapsed, 'it died on the 600ms idle bound, not the 15s first-chunk one').toBeLessThan(6_000);
  });

  it('CONTROL: a genuine 500 response keeps MODEL_CALL_FAILED, unchanged', async () => {
    behaviour.mode = 'error500';
    seedProvider(600_000, null); // a watchdog is armed here, but a 500 must not look like its trip
    const err = await call().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code, 'a genuine HTTP failure must not be mistaken for a watchdog trip').toBe('MODEL_CALL_FAILED');
  });
});

// Proves declared numbers are read exactly, and an external stop cuts without a patience trip.
describe('T83b §F — declared bounds honoured exactly; an external stop is not a trip', () => {
  it('a declared first-chunk bound carries a prefill it is sized for', async () => {
    behaviour.preFirstChunkMs = 900;
    seedProvider(3_000, 3_000);
    const result = await call();
    expect(result.content).toBe('It is done.');
  });

  it('and the SAME prefill dies under a shorter declared bound — the number is read, not ignored', async () => {
    behaviour.preFirstChunkMs = 900;
    seedProvider(400, 3_000);
    const err = await call().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).message).toContain(STREAM_FIRST_CHUNK_TIMEOUT_ERROR);
  });

  it('THE STOP, BEHAVIOURALLY: an external abort CUTS the call and carries no patience code', async () => {
    // Both bounds at 600s, so nothing can fire in the window: only the abort can cut the call.
    behaviour.mode = 'content-then-hold';
    seedProvider(600_000, 600_000);
    const external = new AbortController();
    const chunks: string[] = [];

    const promise = streamingCall((c) => chunks.push(c), external.signal);
    promise.catch(() => {});
    await waitUntil(() => chunks.length > 0);
    external.abort();

    // Bounded so a call that runs on fails here, not as a slow suite timeout.
    const outcome = await Promise.race([
      promise.then(() => 'cut' as const, () => 'cut' as const),
      new Promise<'ran-on'>((r) => { setTimeout(() => r('ran-on'), 2_000); }),
    ]);
    expect(outcome, 'the stop never reached the fetch — the call ran on').toBe('cut');

    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code, 'a user-requested stop must not be mistaken for a watchdog trip')
      .not.toBe(DECLARED_PATIENCE_EXCEEDED_CODE);
    expect((err as AgentError).code).not.toBe(STREAM_IDLE_TIMEOUT_CODE);
    expect((err as Error).message, 'nor may it be NAMED as one')
      .not.toMatch(/declared patience|first-chunk timeout|stream idle timeout/i);
  });
});

// Proves an undeclared row arms this transport's own 300s bound and the log names it honestly.
describe('T83b §G — an undeclared row keeps 300s on both phases, and the log says whose bound it is', () => {
  it('a NULL row arms this transport\'s 300s standing bound, never the hosted 90s default', async () => {
    const armed: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (typeof ms === 'number') armed.push(ms);
      return (realSetTimeout as unknown as (...a: unknown[]) => unknown)(fn, ms, ...rest);
    }) as unknown as typeof setTimeout);

    seedProvider(null, null);
    const result = await call();
    expect(result.content).toBe('It is done.');

    expect(armed, 'the undeclared bound is this transport\'s own 300s').toContain(TRANSPORT_DEFAULT_TIMEOUT_MS);
    // The idle side's 60s cannot discriminate here: ollama-lock's queue timeout shares that number.
    expect(armed, 'stream-patience\'s hosted first-chunk default must not reach this transport')
      .not.toContain(STREAM_FIRST_CHUNK_TIMEOUT_MS);
  });

  it('an undeclared trip is not reported as a "declared" one — the lie the flat ceiling told', () => {
    const tripped = (firstChunk: boolean): StreamWatchdog => ({
      ...makeStreamWatchdog(undefined, 1, 1),
      timedOut: () => true,
      firstChunkTimedOut: () => firstChunk,
    });
    const undeclared: StreamPatience = {
      firstChunkMs: TRANSPORT_DEFAULT_TIMEOUT_MS, idleMs: TRANSPORT_DEFAULT_TIMEOUT_MS,
      firstChunkDeclared: false, idleDeclared: false,
    };
    expect(streamTripBound(tripped(true), undeclared)).toBe('the standing 300000ms first-chunk bound');
    expect(streamTripBound(tripped(false), undeclared)).toBe('the standing 300000ms idle bound');
    expect(streamTripBound(tripped(true), undeclared)).not.toMatch(/declared/i);
    expect(streamTripBound(tripped(false), undeclared)).not.toMatch(/declared/i);

    // The other direction: a declared row is named as declared, per bound, with its own number.
    const declared: StreamPatience = {
      firstChunkMs: 600_000, idleMs: 400_000, firstChunkDeclared: true, idleDeclared: true,
    };
    expect(streamTripBound(tripped(true), declared)).toBe('its declared 600000ms first-chunk bound');
    expect(streamTripBound(tripped(false), declared)).toBe('its declared 400000ms idle bound');

    // A row declared on one side only: one flag for both bounds would report this wrongly.
    const mixed: StreamPatience = {
      firstChunkMs: 600_000, idleMs: TRANSPORT_DEFAULT_TIMEOUT_MS,
      firstChunkDeclared: true, idleDeclared: false,
    };
    expect(streamTripBound(tripped(true), mixed)).toBe('its declared 600000ms first-chunk bound');
    expect(streamTripBound(tripped(false), mixed)).toBe('the standing 300000ms idle bound');
  });

  it('and that decision is the string the real log line opens with', async () => {
    const warned: string[] = [];
    setLogBroadcast((entry) => { if (entry.level === 'warn') warned.push(entry.message); });
    behaviour.mode = 'hold';
    seedProvider(600, 15_000);
    await call().catch(() => {});

    expect(
      warned.some(w => w.startsWith('Ollama call aborted by its declared 600ms first-chunk bound:')),
      `no log line carried the trip's bound; saw: ${JSON.stringify(warned)}`,
    ).toBe(true);
  });
});

// 40s of patience less the 30s transport margin leaves 10s: at 10 tok/s, a 100-token ceiling.
const DOOM_PATIENCE_MS = 40_000;
const DOOM_THROUGHPUT_TOK_PER_SEC = 10;
// The smaller rate is what makes the undeclared-patience case below a real question.
const C1_THROUGHPUT_TOK_PER_SEC = 5;
const DOOM_LONG_MESSAGE = 'x'.repeat(2_000);  // ~500 estimated tokens, over the ceiling
const DOOM_SHORT_MESSAGE = 'Is it done?';     // ~3 estimated tokens, under the ceiling

// An Ollama provider carrying any combination of the three columns the gate reads.
const seedOllamaThroughput = (
  firstChunkMs: number | null,
  prefillTokensPerSec: number | null,
  measuredPrefillTokensPerSec: number | null,
): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, first_chunk_timeout_ms,
                           prefill_tokens_per_sec, measured_prefill_tokens_per_sec, measured_prefill_at,
                           is_validated, created_at, updated_at)
    VALUES ('local-ollama', 'Local Ollama', 'ollama', ?, 'none', ?, ?, ?, datetime('now'), 1, datetime('now'), datetime('now'))
  `).run(stubUrl, firstChunkMs, prefillTokensPerSec, measuredPrefillTokensPerSec);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-ollama', 'local-ollama', 'Local DS4', 'ds4-local', '["text","tools"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('${FXID.n4}', '${FX.n4}', 'm-ollama', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

const callWith = (message: string): Promise<ModelCallResult> => callModel({
  agentId: FXID.n4,
  modelId: 'm-ollama',
  messages: [{ role: 'user', content: message }],
  systemPrompt: 'You are a local model.',
  tools: false,
});

// Proves the Ollama dial site reads the measured rate, and an undeclared row still dials.
describe('fix round 1 §H — the Ollama dial site reads the measurement, under C1\'s rule', () => {
  it('⚠ C1: an Ollama box that CANNOT declare patience from the UI still dials, measured or not', async () => {
    // At 5 tok/s the standing 90s ceiling (~300 tokens) sits under this prompt, so the
    // measured-only row must still dial: a missing guard would refuse it.
    seedOllamaThroughput(null, null, C1_THROUGHPUT_TOK_PER_SEC);
    const result = await callWith(DOOM_LONG_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(ollamaRequests).toBe(1);
  });

  it('I1 RED: with patience DECLARED, the measured rate refuses — zero dials reach the socket', async () => {
    // The whole claim is the counter: a doomed dial must never touch the stub.
    seedOllamaThroughput(DOOM_PATIENCE_MS, null, DOOM_THROUGHPUT_TOK_PER_SEC);
    const err = await callWith(DOOM_LONG_MESSAGE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe(DECLARED_PATIENCE_EXCEEDED_CODE);
    expect((err as AgentError).preDialRefusal).toBe(true);
    expect((err as AgentError).message).toContain(`this provider's measured ${DOOM_THROUGHPUT_TOK_PER_SEC} tok/s`);
    expect(ollamaRequests).toBe(0);
  });

  it('CONTROL: the identical row with no measurement dials exactly as it does today', async () => {
    seedOllamaThroughput(DOOM_PATIENCE_MS, null, null);
    const result = await callWith(DOOM_LONG_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(ollamaRequests).toBe(1);
  });

  it('GREEN: the same measured rate dials a prompt that fits its ceiling', async () => {
    seedOllamaThroughput(DOOM_PATIENCE_MS, null, DOOM_THROUGHPUT_TOK_PER_SEC);
    const result = await callWith(DOOM_SHORT_MESSAGE);
    expect(result.content).toBe('It is done.');
    expect(ollamaRequests).toBe(1);
  });

  it('a DECLARED throughput still refuses here, and still says "declared"', async () => {
    seedOllamaThroughput(DOOM_PATIENCE_MS, DOOM_THROUGHPUT_TOK_PER_SEC, null);
    const err = await callWith(DOOM_LONG_MESSAGE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).message).toContain(`this provider's declared ${DOOM_THROUGHPUT_TOK_PER_SEC} tok/s`);
    expect(ollamaRequests).toBe(0);
  });
});
