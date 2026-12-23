// ════════════════════════════════════════════════════════════════════════════════════════
// FIRST CLAUSE TO THE CALL BEFORE THE SENTENCE ENDS.
//
// A caller on a live phone call should hear the opening clause while the rest is still being
// streamed, the way the dashboard voice already releases clauses. The phone branch of
// `callWithRetryAndFallback` pushes each streamed chunk into `turnCtx.phoneStreamBuffer` and
// hands the call whatever the buffer releases. These cases drive that real entry point over a
// stub model server (the phone-buffer harness: stub SSE server, mocked call session) and read
// what the call session was handed, in order.
// ════════════════════════════════════════════════════════════════════════════════════════
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// The platform resolves `~/.dojo` in exactly one place, `src/home.ts`, so that is
// what a test redirects. Computed inside the factory, which runs before this module's
// own bindings initialise.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-call-first-clause');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

// The live call the streamed parts are queued to; null means no call session.
const spoken: string[] = [];
const callSession: { current: { isEnded: () => boolean; queueAgentSay: (t: string) => void; getSpeechGeneration: () => number } | null } = { current: null };
vi.mock('../../twilio/call-session.js', () => ({ getCallSession: () => callSession.current }));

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-call-first-clause', 'dojo.db'),
  };
});

vi.mock('../../gateway/ws.js', () => ({
  broadcast: () => {},
  stampPersistedRow: (e: unknown) => e,
}));

import { runMigrations } from '../../db/migrations.js';
import { clearSecretsCache } from '../../config/loader.js';
import { clearClientCache } from '../../agent/model.js';
import { StreamingSpeechBuffer } from '../text-sanitize.js';
import { callWithRetryAndFallback, type ModelCallInputs } from '../../agent/v2/steps/call-llm/model-call.js';
import type { AgentTurnState } from '../../agent/v2/state.js';

// Real sockets; a case holds the model's second half open until the test releases it.
vi.setConfig({ testTimeout: 30_000 });

const FAKE_HOME = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-call-first-clause');

// One sentence whose comma lands past the 30-char clause floor; the second half waits on the gate.
const FIRST_CLAUSE = 'The garden needs about forty bags of soil this spring';
const REST_CLAUSE = 'and the mulch can wait until April.';
const OPEN_ANSWER = `${FIRST_CLAUSE}, ${REST_CLAUSE}`;

// Several clauses deep: comma breaks, a sentence end and a pre-conjunction break in one answer.
const PLAN_HEAD = 'I checked both stores this morning, ';
const PLAN_TAIL = 'the one on Fifth has the tiles you liked, and the other one only has plain grey ones. I would order from Fifth today so they arrive by Friday before the kids get home.';
const PLAN_ANSWER = PLAN_HEAD + PLAN_TAIL;

// The echoed-stamp shape whose label itself holds commas.
const STAMP = '[Dec 22, 2026, 9:05 AM UTC-05:00 · the porch repair plan, first draft]';

// ── The stub: one server, the openai wire ──
type Behaviour = 'first-clause-then-hold' | 'many-clauses' | 'stamp-with-comma';
const script: { openai: Behaviour[] } = { openai: [] };
const requests = { openai: 0 };
/** Sockets deliberately left hanging; destroyed in afterAll so the server can close. */
const stalled: http.ServerResponse[] = [];
/** Opens the held stream; set while a 'first-clause-then-hold' answer is mid-flight. */
let releaseHold: (() => void) | null = null;

const take = (): Behaviour => {
  const q = script.openai;
  return q.length > 1 ? (q.shift() as Behaviour) : (q[0] ?? 'many-clauses');
};

let server: http.Server;
let openaiBase = '';
const anthropicBase = '';

const sse = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
const oaChunk = (delta: Record<string, unknown>, finish: string | null = null): string =>
  sse({
    id: 'chatcmpl-first-clause', object: 'chat.completion.chunk', created: 0, model: 'local-ds4',
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

const finishAndClose = (res: http.ServerResponse): void => {
  res.write(oaChunk({}, 'stop'));
  res.end('data: [DONE]\n\n');
};

const serveOpenAI = (res: http.ServerResponse, mode: Behaviour): void => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  if (mode === 'first-clause-then-hold') {
    // The first clause ends at a comma past the clause floor; the rest waits for the test to open the gate.
    res.write(oaChunk({ role: 'assistant', content: `${FIRST_CLAUSE}, ` }));
    stalled.push(res);
    releaseHold = () => {
      releaseHold = null;
      const i = stalled.indexOf(res);
      if (i >= 0) stalled.splice(i, 1);
      res.write(oaChunk({ content: `${REST_CLAUSE} ` }));
      finishAndClose(res);
    };
    return;
  }
  if (mode === 'many-clauses') {
    res.write(oaChunk({ role: 'assistant', content: PLAN_HEAD }));
    res.write(oaChunk({ content: `${PLAN_TAIL} ` }));
    finishAndClose(res);
    return;
  }
  res.write(oaChunk({ role: 'assistant', content: `${STAMP} Saved. ` }));
  res.write(oaChunk({ content: 'All done. ' }));
  finishAndClose(res);
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? '';
    if (url.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'local-ds4', object: 'model' }] }));
      return;
    }
    req.on('data', () => {});
    req.on('end', () => {
      if (url.startsWith('/v1/chat/completions')) {
        requests.openai += 1;
        serveOpenAI(res, take());
      } else {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
      }
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  openaiBase = `http://127.0.0.1:${port}/v1`;
  process.env.ANTHROPIC_BASE_URL = anthropicBase;
});

afterAll(async () => {
  delete process.env.ANTHROPIC_BASE_URL;
  for (const res of stalled) { try { res.destroy(); } catch { /* already gone */ } }
  server.closeAllConnections?.();
  await new Promise<void>(r => server.close(() => r()));
});

/** An openai-compatible provider + model + agent, with the patience it declares. */
const seedOpenAI = (firstChunkMs: number | null, idleMs: number | null): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, first_chunk_timeout_ms, stream_idle_timeout_ms, is_validated, created_at, updated_at)
    VALUES ('local', 'Local DS4', 'openai-compatible', ?, 'none', ?, ?, 1, datetime('now'), datetime('now'))
  `).run(openaiBase, firstChunkMs, idleMs);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-local', 'local', 'Local DS4', 'local-ds4', '["text","tools"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('courier', 'Courier', 'm-local', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

beforeEach(() => {
  fs.rmSync(path.join(FAKE_HOME, '.dojo', 'secrets.yaml'), { force: true });
  clearSecretsCache();
  clearClientCache();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  script.openai = ['many-clauses'];
  requests.openai = 0;
  spoken.length = 0;
  callSession.current = { isEnded: () => false, queueAgentSay: (t) => { spoken.push(t); return true; }, getSpeechGeneration: () => 0 };
});

afterEach(() => {
  releaseHold?.();
  releaseHold = null;
  callSession.current = null;
  mockDb.current?.close();
  mockDb.current = null;
});

const inputs = (): ModelCallInputs => {
  const turnCtx = { phoneStreamBuffer: new StreamingSpeechBuffer(), phoneStreamFlushedAny: false, phoneStreamSaid: [], phoneStreamCallSid: 'CA-test' } as unknown as ModelCallInputs['turnCtx'];
  return {
    agentId: 'courier',
    turnCtx,
    turnNumber: 1,
    messageId: 'msg-1',
    messages: [{ role: 'user', content: 'Is it done?' }],
    systemPrompt: 'You are a local model.',
    isAutoRouted: false,
    isA2ATurn: false,
    excludedModels: [],
    revertTriggerStampOnAbort: () => {},
    assembled: {} as unknown as ModelCallInputs['assembled'],
    routerTier: null,
    counterparty: { kind: 'user' } as unknown as ModelCallInputs['counterparty'],
  };
};

describe('a call hears the first clause while the sentence is still coming', () => {
  it('the first clause is spoken while the second half is still on its way', async () => {
    script.openai = ['first-clause-then-hold'];
    seedOpenAI(6_000, 8_000);
    const call = callWithRetryAndFallback({ modelId: 'm-local' } as unknown as AgentTurnState, 'm-local', inputs());
    // The clause must reach the call although the answer has no sentence end yet: the second half
    // is only written once this wait has passed, so hearing it first is proven, not assumed. The
    // call is still awaited when the wait fails, so a held stream never leaks into the next test.
    let hearFailure: unknown = undefined;
    const heardFirst = vi.waitFor(() => expect(spoken).toEqual([`${FIRST_CLAUSE},`]), { timeout: 3_000 })
      .catch((e: unknown) => { hearFailure = e; })
      .finally(() => { releaseHold?.(); });
    const outcome = await call;
    await heardFirst;
    if (hearFailure !== undefined) throw hearFailure;
    expect(outcome.abandoned === undefined && (outcome.result.content ?? '').trim()).toBe(OPEN_ANSWER);
    expect(spoken.join(' ')).toBe(OPEN_ANSWER);
  });

  it('every part arrives, in order, and together they are the answer', async () => {
    script.openai = ['many-clauses'];
    seedOpenAI(6_000, 5_000);
    const t = inputs();
    const outcome = await callWithRetryAndFallback({ modelId: 'm-local' } as unknown as AgentTurnState, 'm-local', t);
    expect(outcome.abandoned === undefined && (outcome.result.content ?? '').trim()).toBe(PLAN_ANSWER);
    // The turn's end waits on each hand-over the same way, so reading what the call took is fair.
    await Promise.all(t.turnCtx.phoneStreamSaid);
    expect(spoken).toEqual([
      'I checked both stores this morning,',
      'the one on Fifth has the tiles you liked,',
      'and the other one only has plain grey ones.',
      'I would order from Fifth today',
      'so they arrive by Friday before the kids get home.',
    ]);
    expect(spoken.join(' ')).toBe(PLAN_ANSWER);
  });

  it('an echoed time stamp with a comma in its label is never part spoken', async () => {
    script.openai = ['stamp-with-comma'];
    seedOpenAI(6_000, 5_000);
    const t = inputs();
    await callWithRetryAndFallback({ modelId: 'm-local' } as unknown as AgentTurnState, 'm-local', t);
    await Promise.all(t.turnCtx.phoneStreamSaid);
    // The stamp part opens the answer; the short piece after it never reaches a clause cut, so it
    // arrives when the answer ends rather than waiting for the turn's end.
    expect(spoken).toEqual(['Saved.', 'All done.']);
    for (const part of spoken) expect(part).not.toMatch(/[[\]]|porch|UTC|draft/);
  });
});
