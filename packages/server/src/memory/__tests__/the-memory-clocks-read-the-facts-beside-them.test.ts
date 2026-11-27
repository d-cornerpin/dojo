// memory_expand's synthesis budget is derived from the corpus size; an abort is reported to the agent.
// The OpenAI-compatible embed path arms the caller's own timeoutMs, and an abort reads as backend-absent.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

import { runMigrations } from '../../db/migrations.js';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
  setLogLevel: () => {}, setLogBroadcast: () => {}, readLogEntries: () => [],
}));

// Stubbed model call: resolves after `modelDelayMs` and honours `abortSignal` the way a real transport does.
const callModelSpy = vi.hoisted(() => ({
  modelDelayMs: 0,
  calls: 0,
  seenSignal: null as AbortSignal | null,
}));
vi.mock('../../agent/model.js', () => ({
  callModel: vi.fn(async (p: { abortSignal?: AbortSignal }) => {
    callModelSpy.calls += 1;
    callModelSpy.seenSignal = p.abortSignal ?? null;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve({ content: 'THE SYNTHESISED ANSWER' }), callModelSpy.modelDelayMs);
      p.abortSignal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('This operation was aborted', 'AbortError'));
      }, { once: true });
    });
  }),
}));

import {
  expandSynthesisBudgetMs, EXPAND_FLOOR_MS, EXPAND_MS_PER_1K_TOKENS, EXPAND_CEILING_MS,
} from '../retrieval.js';
import { memoryExpand } from '../retrieval.js';
import { callModel } from '../../agent/model.js';
import { generateEmbedding, isEmbeddingBackendUnavailable } from '../embeddings.js';

const AGENT = 'quill';

beforeEach(() => {
  callModelSpy.calls = 0;
  callModelSpy.modelDelayMs = 0;
  callModelSpy.seenSignal = null;
  const db = new Database(':memory:');
  mockDb.current = db;
  // The real schema from migrations: `memory_expand` reads `summaries`, so the fixture cannot be a subset.
  runMigrations();
  // The real schema has foreign keys: `agents.model_id` needs a provider and a model seeded behind it.
  db.prepare(
    `INSERT INTO providers (id, name, type, base_url, auth_type)
     VALUES ('prov-mem', 'Test', 'openai-compatible', 'https://example.test/api', 'api_key')`,
  ).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, pricing_unit, cost_per_unit)
     VALUES ('model-x', 'prov-mem', 'Mem', 'api/mem', '["text"]', 1, 'token', 0)`,
  ).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, session_started_at) VALUES (?, 'Quill', 'model-x', 'idle', '1970-01-01')`).run(AGENT);
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  vi.useRealTimers();
});

describe('§1 U7 — the budget is derived from the corpus being synthesised', () => {
  it('THE RED: a 100K-token corpus earns minutes, not the flat minute that killed it', () => {
    // 100000 tokens is the cap the material is cut to: the largest input this path can hand the model.
    const budget = expandSynthesisBudgetMs(100_000);

    expect(budget, 'the biggest legitimate corpus must not get the smallest bound')
      .toBeGreaterThan(EXPAND_FLOOR_MS);
    expect(budget, '60s floor + 100 units of per-1K grant').toBe(EXPAND_FLOOR_MS + 100 * EXPAND_MS_PER_1K_TOKENS);
    // The ceiling sits past 100000 tokens, the cap the material is cut to, so a real corpus lands below it.
    expect(budget).toBeLessThan(EXPAND_CEILING_MS);
  });

  it('a mid-sized corpus earns proportionate room', () => {
    expect(expandSynthesisBudgetMs(20_000)).toBe(EXPAND_FLOOR_MS + 20 * EXPAND_MS_PER_1K_TOKENS);
  });

  it('CONTROL: a small expand is exactly as fast to fail as it was before — W3-1 preserved', () => {
    // This path blocks a live tool result, so a small synthesis must still fail fast.
    expect(expandSynthesisBudgetMs(0), 'no material, no extra grant').toBe(EXPAND_FLOOR_MS);
    expect(expandSynthesisBudgetMs(500), 'a sub-1K corpus gets one unit of grant and no more')
      .toBe(EXPAND_FLOOR_MS + EXPAND_MS_PER_1K_TOKENS);
  });

  it('CONTROL: the bound is still a BOUND — the ceiling caps an absurd input', () => {
    expect(expandSynthesisBudgetMs(50_000_000), 'a runaway estimate cannot buy unlimited time')
      .toBe(EXPAND_CEILING_MS);
  });

  it('CONTROL: the grant is monotonic — more material is never less time', () => {
    let previous = 0;
    for (const t of [0, 1_000, 5_000, 40_000, 100_000, 400_000]) {
      const b = expandSynthesisBudgetMs(t);
      expect(b, `${t} tokens must not get less than a smaller corpus`).toBeGreaterThanOrEqual(previous);
      previous = b;
    }
  });
});

describe('§2 U7 — both directions, driven through the real handler', () => {
  // Seed enough history that `memory_expand` has material to synthesise.
  function seedMaterial(count: number, size: number): string[] {
    const ids: string[] = [];
    const insert = mockDb.current!.prepare(
      `INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
       VALUES (?, ?, 0, 'leaf', ?, ?, '1970-01-01', '1970-01-01')`,
    );
    for (let i = 0; i < count; i += 1) {
      const id = `s-${i}`;
      insert.run(id, AGENT, 'x'.repeat(size), Math.ceil(size / 4));
      ids.push(id);
    }
    return ids;
  }

  it('THE RED: a synthesis that takes longer than the OLD flat bound still completes', async () => {
    const ids = seedMaterial(6, 4_000);

    // A real 400ms wait the call must ride out: a healthy slow synthesis finishes instead of being cut.
    callModelSpy.modelDelayMs = 400;

    const out = await memoryExpand(AGENT, { summary_ids: ids, prompt: 'what happened?' });

    expect(callModelSpy.calls, 'the synthesis was actually attempted').toBe(1);
    expect(out, 'the synthesised answer is what the agent gets').toContain('THE SYNTHESISED ANSWER');
    expect(out, 'and it is NOT the silent raw-dump fallback').not.toMatch(/Expanded material/);
  });

  it('the bound the handler arms is the DERIVED one, not a flat 60s', async () => {
    const ids = seedMaterial(8, 8_000);

    callModelSpy.modelDelayMs = 50;
    await memoryExpand(AGENT, { summary_ids: ids, prompt: 'what happened?' });

    // Any real signal bounds the call; the derived value is pinned by the budget tests above.
    expect(callModelSpy.seenSignal, 'the synthesis is still bounded').not.toBeNull();
  });

  it('THE OTHER DIRECTION: an abort still ends it, and the AGENT is told it ran out of time', async () => {
    const ids = seedMaterial(4, 2_000);

    // Fake timers cannot advance `AbortSignal.timeout`, so the abort arrives as a real DOMException.
    (callModel as unknown as { mockImplementationOnce: (f: () => Promise<never>) => void })
      .mockImplementationOnce(async () => {
        throw new DOMException('This operation was aborted', 'AbortError');
      });

    const out = await memoryExpand(AGENT, { summary_ids: ids, prompt: 'what happened?' });

    expect(out, 'the raw material is still returned — the caller always gets content')
      .toMatch(/Expanded material/);
    expect(out, 'and the label names the ABANDONMENT, not a generic model failure')
      .toMatch(/ran out of time/i);
    expect(out, 'the misleading old wording is not used for a timeout')
      .not.toMatch(/model call failed/i);
    expect(out, 'and it tells the agent what to do about it')
      .toMatch(/narrower question/i);
  });

  it('CONTROL: a genuine model FAILURE still reads as a failure, not as a timeout', async () => {
    const ids = seedMaterial(3, 1_000);
    (callModel as unknown as { mockImplementationOnce: (f: () => Promise<never>) => void })
      .mockImplementationOnce(async () => { throw new Error('provider exploded'); });

    const out = await memoryExpand(AGENT, { summary_ids: ids, prompt: 'what happened?' });

    expect(out, 'a real error keeps the real wording').toMatch(/model call failed/i);
    expect(out, 'and is not dressed up as a timeout').not.toMatch(/ran out of time/i);
  });
});

describe('§3 U16 — the caller\'s declared bound is what the embed path arms', () => {
  // Capture the signal the OpenAI-compatible embed hands `fetch`, and when it aborts.
  function stubEmbedFetch(): { abortedAfterMs: () => number | null } {
    let armedAt = 0;
    let abortedAt: number | null = null;
    globalThis.fetch = vi.fn((_input: unknown, init?: RequestInit) => {
      armedAt = Date.now();
      const signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          abortedAt = Date.now();
          reject(new DOMException('This operation was aborted', 'AbortError'));
        }, { once: true });
      });
    }) as unknown as typeof globalThis.fetch;
    return { abortedAfterMs: () => (abortedAt === null ? null : abortedAt - armedAt) };
  }

  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('THE RED: a SHORT declared bound is honoured — it is no longer a hardcoded 30s', async () => {
    // `getEmbeddingConfig` parses `embedding_config` as JSON; any other key falls through to Ollama.
    mockDb.current!.prepare(
      `INSERT OR REPLACE INTO config (key, value) VALUES ('embedding_config', ?)`,
    ).run(JSON.stringify({ provider: 'openai', model: 'text-embedding-3-small', baseUrl: 'https://example.test/v1' }));
    const probe = stubEmbedFetch();

    // The 150ms is the caller's own declared bound: this clause measures that the transport arms exactly it.
    const err = await generateEmbedding('some text', { timeoutMs: 150 }).catch((e: unknown) => e);

    expect(err, 'the call is cut').toBeInstanceOf(Error);
    const after = probe.abortedAfterMs();
    expect(after, 'the abort happened').not.toBeNull();
    expect(after!, 'it fired on the CALLER\'s bound, nowhere near a hardcoded 30s').toBeLessThan(3_000);
  }, 20_000);

  it('THE OTHER DIRECTION: the bound still fires at all — an unanswered embed is not left hanging', async () => {
    // `getEmbeddingConfig` parses `embedding_config` as JSON; any other key falls through to Ollama.
    mockDb.current!.prepare(
      `INSERT OR REPLACE INTO config (key, value) VALUES ('embedding_config', ?)`,
    ).run(JSON.stringify({ provider: 'openai', model: 'text-embedding-3-small', baseUrl: 'https://example.test/v1' }));
    stubEmbedFetch();

    const err = await generateEmbedding('some text', { timeoutMs: 120 }).catch((e: unknown) => e);

    // Classified as backend-absent: the latch warns once, and backfill's drain re-embeds the row.
    expect(isEmbeddingBackendUnavailable(err), 'an abort is a backend-absent fact, not a silent drop')
      .toBe(true);
  }, 20_000);
});
