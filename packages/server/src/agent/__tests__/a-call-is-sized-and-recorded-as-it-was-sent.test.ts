import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, db, bodyOf, callOn, HISTORY } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const call = async (form: 'compatible' | 'ollama', extra: Record<string, unknown>) => (await import('../model.js')).callModel({
  agentId: `a-${form}`, modelId: `m-${form}`, messages: structuredClone(HISTORY), systemPrompt: 'You are a helpful agent.', ...extra,
});
const sentLimit = (i: number) => (bodyOf(i).max_tokens ?? bodyOf(i).max_completion_tokens) as number;
const abilities = (list: string) => db.current!.prepare('UPDATE models SET capabilities = ? WHERE id = ?').run(list, 'm-compatible');

describe('a short engine job', () => {
  it('is sent its own output limit when the model will not reason first', async () => {
    abilities('["text","tools"]');
    const result = await call('compatible', { purpose: 'ask_title', tools: false });
    expect(sentLimit(0)).toBe(64);
    expect(result.outputRoom?.sent).toBe(64);
  });

  it('keeps the everyday limit on a model that may reason first', async () => {
    await call('compatible', { purpose: 'ask_title', tools: false });
    expect(sentLimit(0)).toBeGreaterThan(64);
  });
});

describe('a picture sent to a local model with a declared reading speed', () => {
  it('is counted as a picture, not as prose, on both connections', async () => {
    db.current!.prepare("UPDATE providers SET prefill_tokens_per_sec = 500, first_chunk_timeout_ms = 120000").run();
    const messages = [{ role: 'user' as const, content: [
      { type: 'text' as const, text: 'What is this?' },
      { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'A'.repeat(400_000) } },
    ] }];
    for (const form of ['compatible', 'ollama'] as const) {
      await expect(callOn(form, false, messages)).resolves.toMatchObject({ content: 'Plain answer.' });
    }
  });
});

describe('a provider that reports no usage', () => {
  it('records the reasoning and the replayed actions, and no divisor to calibrate from', async () => {
    wire.replies.push({ text: `<think>${'y'.repeat(8_000)}</think>ok`, usage: null });
    const messages = structuredClone(HISTORY);
    (messages[1].content as Array<{ input: unknown }>)[0].input = { arg: 'z'.repeat(40_000) };
    await callOn('compatible', false, messages);
    const row = db.current!.prepare('SELECT input_tokens, output_tokens, estimator_chars_per_token AS d FROM cost_records').get() as { input_tokens: number; output_tokens: number; d: number | null };
    expect(row.input_tokens).toBeGreaterThan(10_000);
    expect(row.output_tokens).toBeGreaterThan(2_000);
    expect(row.d).toBeNull();
  });
});

describe('a call with a picture', () => {
  it('leaves the measured characters per token as the text calls set it', async () => {
    const text = 'word '.repeat(2_400);
    const picture = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'A'.repeat(400_000) } };
    const reading = () => db.current!.prepare("SELECT measured_chars_per_token AS d FROM providers WHERE id = 'p-compatible'").get() as { d: number | null };
    wire.replies.push({ text: 'ok', usage: { prompt_tokens: 3_000, completion_tokens: 4 } });
    await callOn('compatible', false, [{ role: 'user', content: text }]);
    const measured = reading().d;
    expect(measured).toBeGreaterThan(3);
    wire.replies.push({ text: 'ok', usage: { prompt_tokens: 8_767, completion_tokens: 4 } });
    await callOn('compatible', false, [{ role: 'user', content: [{ type: 'text', text }, picture] }]);
    expect(reading().d).toBe(measured);
  });
});
