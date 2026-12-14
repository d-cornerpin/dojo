// A provider call the engine cut off partway is still billed: the provider bills it, so the ledger says so.
// What is NOT billed is a call the provider refused before it accepted one.
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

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

vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({
  broadcast: () => {},
  stampPersistedRow: (e: unknown) => e,
}));

/** What the next mocked stream does: what it emits, and how it ends. */
type Play = (emit: (event: string, value: unknown) => void, signal?: AbortSignal) => Promise<unknown>;
const plays: Play[] = [];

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

import { useProviderWire, wire, db } from './fixtures/provider-wire.js';
import { CHARS_PER_TOKEN, estimateRequestTokens } from '../../memory/budget.js';
import { callModel } from '../model.js';
import { patienceFloorFor } from '../../tracker/assignee-patience.js';

vi.setConfig({ testTimeout: 30_000 });

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const costRows = (): Array<Record<string, unknown>> =>
  db.current!.prepare('SELECT * FROM cost_records').all() as Array<Record<string, unknown>>;

/** Holds the Anthropic-direct provider to the two bounds a case gives it. */
const boundAnthropic = (firstChunkMs: number, idleMs: number): void => {
  db.current!.prepare('UPDATE providers SET first_chunk_timeout_ms = ?, stream_idle_timeout_ms = ? WHERE id = ?')
    .run(firstChunkMs, idleMs, 'p-anthropic');
};

/** What the provider reports when it accepted a call: the real counts, and the cache split. */
const ACCEPTED_USAGE = { input_tokens: 40, output_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 3 };

/** Resolves when the engine's signal aborts, whichever abort that was. Waiting is not a race. */
const untilAborted = (signal?: AbortSignal): Promise<void> => signal?.aborted
  ? Promise.resolve()
  : new Promise<void>(r => signal?.addEventListener('abort', () => r(), { once: true }));

const callDirect = (abortSignal?: AbortSignal) => callModel({
  agentId: 'a-anthropic',
  modelId: 'm-anthropic',
  messages: [{ role: 'user', content: 'Is it done?' }],
  systemPrompt: 'You are a direct model.',
  tools: false,
  abortSignal,
});

/** What the platform says the request that left costs: its own chars, over this provider's own divisors
 *  (nothing has measured this provider, so the standing four characters a token is what both sides spend). */
const estimateOfSentRequest = (): number => {
  const sent = JSON.parse(wire.http[0].body) as { messages: Array<{ content: unknown }>; tools?: unknown };
  const proseChars = sent.messages.reduce(
    (n, m) => n + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content ?? '').length), 0);
  return estimateRequestTokens({ proseChars, schemaChars: JSON.stringify(sent.tools ?? []).length }, { prose: null, dense: null }).tokens;
};

beforeEach(() => { plays.length = 0; });

describe('a refusal before the provider accepted is not billed', () => {
  it('writes no ledger row', async () => {
    wire.replies.push({ status: 429, message: 'rate limit reached' });
    await expect(callModel({
      agentId: 'a-compatible',
      modelId: 'm-compatible',
      messages: [{ role: 'user', content: 'Is it done?' }],
      systemPrompt: 'You are a local model.',
      tools: false,
    })).rejects.toThrow();
    expect(costRows()).toHaveLength(0);
  });
});

describe('a stream the provider cut off partway', () => {
  it('the watchdog cut leaves one row: the real input tokens, no latency, and the patience floor unchanged', async () => {
    boundAnthropic(60_000, 60);   // the idle bound fires: text arrived, then nothing ever again
    const floorBefore = patienceFloorFor('a-anthropic');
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
    expect(patienceFloorFor('a-anthropic')).toEqual(floorBefore);
  });

  it('the owner\'s Stop leaves one row too: a call the provider accepted is a call it billed', async () => {
    boundAnthropic(60_000, 60_000);   // the watchdog never fires here: the stop is the only abort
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

  it('the one-hour part of the write is priced at the row\'s one-hour price', async () => {
    boundAnthropic(60_000, 60_000);   // the watchdog never fires here: the stop is the only abort
    db.current!.prepare('UPDATE models SET cache_write_cost_per_m = 12, cache_write_1h_cost_per_m = 20 WHERE id = ?').run('m-anthropic');
    const stop = new AbortController();
    plays.push(async (emit, signal) => {
      emit('streamEvent', { type: 'message_start', message: { usage: {
        cache_creation_input_tokens: 1000, cache_creation: { ephemeral_1h_input_tokens: 400 },
      } } });
      emit('text', 'Half an answer.');
      stop.abort();
      await untilAborted(signal);
    });
    await expect(callDirect(stop.signal)).rejects.toThrow();
    const rows = costRows();
    expect(rows).toHaveLength(1);
    // 400 of the 1000 written tokens live an hour, the rest five minutes; the unpriced row adds nothing else.
    expect(rows[0].cost_usd).toBe((400 * 20 + 600 * 12) / 1_000_000);
  });

  it('a throw after the call was already priced adds no second row', async () => {
    boundAnthropic(60_000, 60_000);
    plays.push(async (emit) => {
      emit('streamEvent', { type: 'message_start', message: { usage: ACCEPTED_USAGE } });
      emit('text', 'A whole answer.');
      // The answer's own end-of-turn marker cannot be read: the throw lands after the call was priced.
      return { content: [], usage: ACCEPTED_USAGE, get stop_reason(): string { throw new Error('the stop reason is unreadable'); } };
    });
    await expect(callDirect()).rejects.toThrow('the stop reason is unreadable');
    expect(costRows()).toHaveLength(1);
  });
});

describe('an OpenAI-style stream that ends with no finish reason', () => {
  it('bills one row at the request\'s own estimate, with no latency', async () => {
    wire.replies.push({ cut: 'Half an answer.' });
    await expect(callModel({
      agentId: 'a-compatible',
      modelId: 'm-compatible',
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
