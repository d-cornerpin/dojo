// A provider call the engine cut off partway is still billed: the provider bills it, so the ledger says so.
// What is NOT billed is a call the provider refused before it accepted one.
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// The platform resolves `~/.dojo` in one place, `src/home.ts`, so that is what a test redirects.
// Computed inside the factory, which runs before this module's own bindings initialise.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    homeDir: (): string => p.join(o.tmpdir(), 'dojo-cut-call'),
    dojoDir: (...segs: string[]): string => p.join(o.tmpdir(), 'dojo-cut-call', '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join('/tmp', 'dojo-cut-call', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({
  broadcast: () => {},
  stampPersistedRow: (e: unknown) => e,
}));

/** What the next mocked stream does: what it emits, and how it ends. */
type Play = (emit: (event: string, value: unknown) => void, signal?: AbortSignal) => Promise<unknown>;
const plays: Play[] = [];

/** What the local OpenAI-shaped server does with the next request. `null` refuses it before it accepts
 *  one; a string is one piece of an answer, then the connection goes with no finish reason. */
const openaiCut: { text: string | null } = { text: null };

// The Anthropic client, faked at the SDK edge. Each case queues a `Play`; the stream emits what
// that play says, and ends the way the real SDK does when the request's signal aborts.
vi.mock('@anthropic-ai/sdk', () => {
  class FakeStream {
    private handlers: Record<string, Array<(value: never) => void>> = {};
    constructor(private play: Play, private signal?: AbortSignal) {}
    on(event: string, handler: (value: never) => void): FakeStream {
      (this.handlers[event] ??= []).push(handler);
      return this;
    }
    finalMessage(): Promise<unknown> {
      return new Promise((resolve, reject) => {
        if (this.signal?.aborted) { reject(new Error('Request was aborted.')); return; }
        const emit = (event: string, value: unknown): void => {
          for (const handler of this.handlers[event] ?? []) (handler as (value: unknown) => void)(value);
        };
        const abort = (): void => reject(new Error('Request was aborted.'));
        this.signal?.addEventListener('abort', abort, { once: true });
        this.play(emit, this.signal).then(
          (message) => { if (this.signal?.aborted) abort(); else resolve(message); },
          () => abort(),
        );
      });
    }
  }
  class FakeAnthropic {
    static APIError = class APIError extends Error {};
    messages = {
      stream: (_params: unknown, options?: { signal?: AbortSignal }): FakeStream =>
        new FakeStream(plays.shift() ?? (async () => ({})), options?.signal),
    };
  }
  return { default: FakeAnthropic, APIError: FakeAnthropic.APIError };
});

import { runMigrations } from '../../db/migrations.js';
import { CHARS_PER_TOKEN, estimateRequestTokens } from '../../memory/budget.js';
import { clearSecretsCache, setProviderCredential } from '../../config/loader.js';
import { recordCutCallCost } from '../failed-call.js';
import { callModel, clearClientCache } from '../model.js';
import { patienceFloorFor } from '../../tracker/assignee-patience.js';

vi.setConfig({ testTimeout: 30_000 });

/** One openai-compatible provider, one model and one agent, at the given base URL. */
const seed = (baseUrl: string): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('local', 'Local', 'openai-compatible', ?, 'none', 1, datetime('now'), datetime('now'))
  `).run(baseUrl);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-local', 'local', 'Local', 'local-model', '["text","tools"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('courier', 'Courier', 'm-local', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

const costRows = (): Array<Record<string, unknown>> =>
  mockDb.current!.prepare('SELECT * FROM cost_records').all() as Array<Record<string, unknown>>;

/** The Anthropic-direct provider, held to the two bounds a case gives it. */
const seedAnthropic = (firstChunkMs: number, idleMs: number): void => {
  clearSecretsCache();
  setProviderCredential('anth', 'sk-ant-stub');
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, first_chunk_timeout_ms, stream_idle_timeout_ms, is_validated, created_at, updated_at)
    VALUES ('anth', 'Anthropic Direct', 'anthropic', NULL, 'api_key', ?, ?, 1, datetime('now'), datetime('now'))
  `).run(firstChunkMs, idleMs);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-anth', 'anth', 'Claude Direct', 'claude-stub', '["text","tools"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('pacer', 'Pacer', 'm-anth', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

/** What the provider reports when it accepted a call: the real counts, and the cache split. */
const ACCEPTED_USAGE = { input_tokens: 40, output_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 3 };

/** Resolves when the engine's signal aborts, whichever abort that was. Waiting is not a race. */
const untilAborted = (signal?: AbortSignal): Promise<void> => signal?.aborted
  ? Promise.resolve()
  : new Promise<void>(r => signal?.addEventListener('abort', () => r(), { once: true }));

const callDirect = (abortSignal?: AbortSignal) => callModel({
  agentId: 'pacer',
  modelId: 'm-anth',
  messages: [{ role: 'user', content: 'Is it done?' }],
  systemPrompt: 'You are a direct model.',
  tools: false,
  abortSignal,
});

let server: http.Server;
let baseUrl = '';
/** The body of the last request that reached the local server, as it left. */
let sentBody = '';

/** What the platform says the request that left costs: its own chars, over this provider's own divisors
 *  (nothing has measured `local`, so the standing four characters a token is what both sides spend). */
const estimateOfSentRequest = (): number => {
  const sent = JSON.parse(sentBody) as { messages: Array<{ content: unknown }>; tools?: unknown };
  const proseChars = sent.messages.reduce(
    (n, m) => n + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content ?? '').length), 0);
  return estimateRequestTokens({ proseChars, schemaChars: JSON.stringify(sent.tools ?? []).length }, { prose: null, dense: null }).tokens;
};

beforeAll(async () => {
  // By default every request is refused before the provider accepts one: a rate limit that never became an answer.
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += String(c); });
    req.on('end', () => {
      sentBody = raw;
      if (openaiCut.text === null) {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'rate limit reached', type: 'rate_limit_error' } }));
        return;
      }
      // One piece of the answer, then the connection drops: no finish reason, no `data: [DONE]`.
      const chunk = { id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'local-model',
        choices: [{ index: 0, delta: { content: openaiCut.text }, finish_reason: null }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify(chunk)}\n\n`, () => res.destroy());
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>(r => server.close(() => r()));
});

beforeEach(() => {
  clearClientCache();
  plays.length = 0;
  openaiCut.text = null;
  sentBody = '';
  mockDb.current = new Database(':memory:');
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  seed(baseUrl);
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a call the provider cut off is billed', () => {
  it('writes one ledger row, with no latency and the characters as the only measure of output', () => {
    recordCutCallCost({
      agentId: 'courier', modelId: 'm-local', providerId: 'local',
      inputTokens: 123, inputIsEstimate: true, outputChars: 400,
    });
    const rows = costRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].model_id).toBe('m-local');
    expect(rows[0].input_tokens).toBe(123);
    expect(rows[0].output_tokens).toBe(Math.ceil(400 / CHARS_PER_TOKEN));
    // A stalled call is no measure of how long a real call takes, so it must not join that reading.
    expect(rows[0].latency_ms).toBeNull();
  });
});

describe('a refusal before the provider accepted is not billed', () => {
  it('writes no ledger row', async () => {
    await expect(callModel({
      agentId: 'courier',
      modelId: 'm-local',
      messages: [{ role: 'user', content: 'Is it done?' }],
      systemPrompt: 'You are a local model.',
      tools: false,
    })).rejects.toThrow();
    expect(costRows()).toHaveLength(0);
  });
});

describe('a stream the provider cut off partway', () => {
  it('the watchdog cut leaves one row: the real input tokens, and no latency', async () => {
    seedAnthropic(60_000, 60);   // the idle bound fires: text arrived, then nothing ever again
    plays.push(async (emit, signal) => {
      emit('streamEvent', { type: 'message_start', message: { usage: ACCEPTED_USAGE } });
      emit('streamEvent', { type: 'content_block_delta' });
      emit('text', 'Half an answer.');
      await untilAborted(signal);
    });
    await expect(callDirect()).rejects.toThrow();
    const rows = costRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].input_tokens).toBe(ACCEPTED_USAGE.input_tokens);   // what the provider counted, not an estimate
    expect(rows[0].cache_read_tokens).toBe(ACCEPTED_USAGE.cache_read_input_tokens);
    expect(rows[0].latency_ms).toBeNull();
    // The characters are the only measure of output: the text, and the two of an empty tool list.
    expect(rows[0].output_tokens).toBe(Math.ceil(('Half an answer.'.length + '[]'.length) / CHARS_PER_TOKEN));
  });

  it('the owner\'s Stop leaves one row too: a call the provider accepted is a call it billed', async () => {
    seedAnthropic(60_000, 60_000);   // the watchdog never fires here: the stop is the only abort
    const stop = new AbortController();
    plays.push(async (emit, signal) => {
      emit('streamEvent', { type: 'message_start', message: { usage: ACCEPTED_USAGE } });
      emit('text', 'Half an answer.');
      stop.abort();
      await untilAborted(signal);
    });
    await expect(callDirect(stop.signal)).rejects.toThrow();
    const rows = costRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].input_tokens).toBe(ACCEPTED_USAGE.input_tokens);
    expect(rows[0].latency_ms).toBeNull();
  });

  it('a throw after the call was already priced adds no second row', async () => {
    seedAnthropic(60_000, 60_000);
    plays.push(async (emit) => {
      emit('streamEvent', { type: 'message_start', message: { usage: ACCEPTED_USAGE } });
      emit('text', 'A whole answer.');
      // The answer's own end-of-turn marker cannot be read: the throw lands after the call was priced.
      return { content: [], usage: ACCEPTED_USAGE, get stop_reason(): string { throw new Error('the stop reason is unreadable'); } };
    });
    await expect(callDirect()).rejects.toThrow('the stop reason is unreadable');
    expect(costRows()).toHaveLength(1);
  });

  it('a cut row does not lengthen the worker\'s patience floor', async () => {
    seedAnthropic(60_000, 60);
    const before = patienceFloorFor('pacer');
    plays.push(async (emit, signal) => {
      emit('streamEvent', { type: 'message_start', message: { usage: ACCEPTED_USAGE } });
      emit('text', 'Half an answer.');
      await untilAborted(signal);
    });
    await expect(callDirect()).rejects.toThrow();
    expect(patienceFloorFor('pacer')).toEqual(before);
  });
});

describe('an OpenAI-style stream that ends with no finish reason', () => {
  it('bills one row at the request\'s own estimate, with no latency', async () => {
    openaiCut.text = 'Half an answer.';
    await expect(callModel({
      agentId: 'courier',
      modelId: 'm-local',
      messages: [{ role: 'user', content: 'Is it done?' }],
      systemPrompt: 'You are a local model.',
      tools: false,
    })).rejects.toThrow();
    const rows = costRows();
    expect(rows).toHaveLength(1);
    // The provider never counted this call, so the request's own estimate is the only measure of its input.
    expect(rows[0].input_tokens).toBe(estimateOfSentRequest());
    expect(rows[0].estimated_input_tokens).toBeNull();
    expect(rows[0].latency_ms).toBeNull();
    expect(rows[0].output_tokens).toBe(Math.ceil('Half an answer.'.length / CHARS_PER_TOKEN));
  });
});