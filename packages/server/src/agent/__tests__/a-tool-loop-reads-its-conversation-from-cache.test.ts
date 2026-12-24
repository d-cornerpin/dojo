// A tool loop reads its conversation from cache: on the Anthropic request the end of the stable
// region and the last block of the request carry the cache mark beside the tool and instruction
// marks, and the caller's own message objects never carry one into the turn's next call.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, db, HISTORY } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

type Msg = (typeof HISTORY)[number];
type Request = { messages: Array<{ content: unknown }> };

const call = async (stableUntil?: number, messages: Msg[] = structuredClone(HISTORY), purpose = 'agent_turn'): Promise<void> => {
  await (await import('../model.js')).callModel({
    agentId: 'a-anthropic', modelId: 'm-anthropic', messages, systemPrompt: 'You are a helpful agent.', stableUntil, purpose,
  });
};

const callOpenAIForm = async (stableUntil?: number): Promise<void> => {
  await (await import('../model.js')).callModel({
    agentId: 'a-openai', modelId: 'm-openai', messages: structuredClone(HISTORY), systemPrompt: 'You are a helpful agent.', stableUntil,
  });
};

const callOpenRouter = async (stableUntil?: number): Promise<void> => {
  await (await import('../model.js')).callModel({
    agentId: 'a-openrouter', modelId: 'm-openrouter', messages: structuredClone(HISTORY), systemPrompt: 'You are a helpful agent.', stableUntil,
  });
};

/** The newest cost row's input side, exactly as the ledger stored it. */
const latestCost = (): { input_tokens: number; cache_read_tokens: number | null; cache_creation_tokens: number | null } =>
  db.current!.prepare('SELECT input_tokens, cache_read_tokens, cache_creation_tokens FROM cost_records ORDER BY rowid DESC LIMIT 1')
    .get() as { input_tokens: number; cache_read_tokens: number | null; cache_creation_tokens: number | null };

const marksIn = (text: string): number => text.split('cache_control').length - 1;
const request = (i: number): Request => wire.anthropic[i] as Request;
/** The request messages carrying a mark, by index. */
const markedIndexes = (req: Request): number[] =>
  req.messages.map((m, i) => (marksIn(JSON.stringify(m)) > 0 ? i : -1)).filter((i) => i >= 0);

/** The main agent's id, set the way the settings route sets it, with the config cache made cold. */
const setPrimary = async (agentId: string): Promise<void> => {
  db.current!.prepare(`INSERT INTO config (key, value, updated_at) VALUES ('primary_agent_id', ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(agentId);
  (await import('../../config/platform.js')).clearPlatformConfigCache();
};

/** Every cache mark's life in the i-th Anthropic request, in the request's real order: tools, system, messages. */
const ttlsInOrder = (i: number): Array<'1h' | undefined> => {
  const req = wire.anthropic[i] as { tools?: unknown; system?: unknown; messages: unknown };
  const ttls: Array<'1h' | undefined> = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'cache_control') ttls.push((x as { ttl?: '1h' }).ttl);
        else walk(x);
      }
    }
  };
  walk(req.tools); walk(req.system); walk(req.messages);
  return ttls;
};

describe('a tool loop reads its conversation from cache', () => {
  it('a stable region of three marks its end and the last block of the request', async () => {
    await call(3);
    expect(marksIn(JSON.stringify(wire.anthropic[0]))).toBe(4);
    const regionEnd = request(0).messages[2].content as Array<Record<string, unknown>>;
    expect(marksIn(JSON.stringify(regionEnd[regionEnd.length - 1]))).toBe(1);
    const last = request(0).messages[4].content as unknown[];
    expect(last).toHaveLength(1);
    expect(last[0]).toMatchObject({ type: 'text', cache_control: { type: 'ephemeral' } });
  });

  it('a call with no stable region carries only the tools and instructions marks', async () => {
    await call(undefined);
    expect(marksIn(JSON.stringify(wire.anthropic[0]))).toBe(2);
    expect(marksIn(JSON.stringify(request(0).messages))).toBe(0);
  });

  it('a stable region of none marks only the last message', async () => {
    await call(0);
    expect(marksIn(JSON.stringify(wire.anthropic[0]))).toBe(3);
    expect(markedIndexes(request(0))).toEqual([4]);
  });

  it('a stable region past the array marks only the last message', async () => {
    await call(99);
    expect(marksIn(JSON.stringify(wire.anthropic[0]))).toBe(3);
    expect(markedIndexes(request(0))).toEqual([4]);
  });

  it('a stable region ending on the last message writes one mark there', async () => {
    await call(5);
    expect(marksIn(JSON.stringify(wire.anthropic[0]))).toBe(3);
    expect(markedIndexes(request(0))).toEqual([4]);
    expect(marksIn(JSON.stringify(request(0).messages[4]))).toBe(1);
  });

  it('the turn calls the grown request again without a mark riding on the shared messages', async () => {
    const messages = structuredClone(HISTORY);
    await call(3, messages);
    messages.push({ role: 'assistant', content: 'It means the file was greeting you.' });
    messages.push({ role: 'user', content: 'Anything else in it?' });
    await call(3, messages);
    expect(marksIn(JSON.stringify(wire.anthropic[1]))).toBe(4);
    expect(JSON.stringify(messages)).not.toContain('cache_control');
  });

  it('the OpenAI-style connection with a plain contract sends no cache mark at all', async () => {
    await callOpenAIForm(3);
    expect(wire.http[0].body).not.toContain('cache_control');
  });

  it('a cache write the provider reports leaves the uncached count, so the ledger prices the write', async () => {
    wire.replies.push({ text: 'Done.', usage: { prompt_tokens: 1000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 200, cache_write_tokens: 300 } } });
    await callOpenRouter();
    const row = latestCost();
    expect(row.input_tokens).toBe(500);
    expect(row.cache_read_tokens).toBe(200);
    expect(row.cache_creation_tokens).toBe(300);
  });

  it('a write the provider does not report keeps the whole remainder uncached', async () => {
    wire.replies.push({ text: 'Done.', usage: { prompt_tokens: 1000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 200 } } });
    await callOpenRouter();
    const row = latestCost();
    expect(row.input_tokens).toBe(800);
    expect(row.cache_read_tokens).toBe(200);
    expect(row.cache_creation_tokens).toBeNull();
  });

  it('a tool-call turn with no text passes its mark to the message before it', async () => {
    await callOpenRouter(2);
    const body = JSON.parse(wire.http[0].body) as Request;
    const before = body.messages[1].content as unknown[];
    expect(before[before.length - 1]).toMatchObject({ type: 'text', cache_control: { type: 'ephemeral' } });
    expect(marksIn(JSON.stringify(body.messages[2]))).toBe(0);
    expect(marksIn(wire.http[0].body)).toBe(3);
  });

  it('the main agent keeps its stable marks for an hour and the last block for five minutes', async () => {
    await setPrimary('a-anthropic');
    await call(3);
    // tools, instructions, the stable region: an hour; the request's last block: the shorter life.
    expect(ttlsInOrder(0)).toEqual(['1h', '1h', '1h', undefined]);
  });

  it('a utility call under the main agent carries no one-hour mark', async () => {
    await setPrimary('a-anthropic');
    await call(undefined, undefined, 'memory_summarize');
    expect(ttlsInOrder(0).filter(Boolean)).toEqual([]);
  });

  it('another agent carries no one-hour mark anywhere in its request', async () => {
    await setPrimary('a-openai');
    await call(3);
    expect(ttlsInOrder(0)).toEqual([undefined, undefined, undefined, undefined]);
  });
});
