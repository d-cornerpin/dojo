// A `<tool_call>` block inside a code fence, with words of the answer outside it, is an example: never run, shown
// whole. A call of another form quoted beside words may be one, so it is shown and held once. An unquoted call runs.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, db, HISTORY } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const block = (name = 'file_read', args = '{"arg":"/y"}') => `<tool_call>\n<name>${name}</name>\n<arguments>\n${args}\n</arguments>\n</tool_call>`;
const fence = (body: string) => `\`\`\`\n${body}\n\`\`\``;
const EXAMPLE = `Like this:\n${fence(block())}\nThat is all.`;
type Ask = { form?: 'compatible' | 'ollama' | 'sdk'; abilities?: string; forced?: boolean };

async function answered(text: string, { form = 'compatible', abilities, forced }: Ask = {}) {
  if (abilities) db.current!.prepare('UPDATE models SET capabilities = ? WHERE id = ?').run(abilities, `m-${form}`);
  if (form === 'sdk') {
    (globalThis as { __scriptedAgentSdk?: unknown }).__scriptedAgentSdk = { query: () => (async function* () {
      yield { type: 'assistant', message: { content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } } };
    })() };
  } else wire.replies.push({ text, pieces: text.match(/[\s\S]{1,5}/g)! });
  const onChunk = vi.fn();
  const r = await (await import('../model.js')).callModel({
    agentId: `a-${form}`, modelId: `m-${form}`, messages: structuredClone(HISTORY), systemPrompt: 's', forceReply: forced, onChunk,
  });
  return { ...r, streamed: onChunk.mock.calls.map((c) => String(c[0])).join('') };
}

describe('a quoted tool call is not run', () => {
  it.each<[string, Ask]>([
    ['given its tools the normal way', {}],
    ['told to write its calls', { abilities: '["text"]' }],
    ['on Ollama, told to write its calls', { form: 'ollama', abilities: '["text"]' }],
    ['on the subscription', { form: 'sdk' }],
  ])('a fenced example stays whole for a model %s', async (_who, ask) => {
    const r = await answered(EXAMPLE, ask);
    expect(r.toolCalls).toEqual([]);
    expect(r.content).toBe(EXAMPLE);
    expect(r.streamed).toBe(EXAMPLE);
  });

  const TAGS = {
    invoke: '<invoke name="file_read">\n<parameter name="arg">/y</parameter>\n</invoke>',
    function_call: `<function_call name="file_read" arguments='{"arg":"/y"}' />`,
    pipe: '<|tool_call>call:file_read(arg="/y")<tool_call|>',
  };
  it.each(Object.entries(TAGS))('a quoted %s call beside words stays in the answer and is held, not run at once', async (_form, call) => {
    for (const text of [`Like this:\n${fence(call)}\nThat is all.`, ...(call.includes('\n') ? [] : [`Write \`${call}\` to read it.`])]) {
      const r = await answered(text);
      expect(r.toolCalls.map((c) => c.id.startsWith('text_tool_beside_'))).toEqual([true]);
      expect(r.content).toBe(text);
      expect(r.streamed).toBe(text);
    }
  });

  it('a real call beside quoted examples of other forms runs alone, and they stay', async () => {
    const said = `Forms:\n${fence(TAGS.invoke)}\nor \`${TAGS.function_call}\`.`;
    const r = await answered(`${said}\n${TAGS.pipe}`);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.content).toBe(said);
  });

  it('a bare call beside a fenced example runs, and the example stays', async () => {
    const r = await answered(`The form is:\n${fence(block('web_fetch'))}\nNow reading.\n${block()}`);
    expect(r.toolCalls.map((c) => c.name)).toEqual(['file_read']);
    expect(r.content).toBe(`The form is:\n${fence(block('web_fetch'))}\nNow reading.`);
    expect(r.streamed).toContain('<name>web_fetch</name>');
    expect(r.streamed.split('<tool_call>')).toHaveLength(2);
  });

  it('an example written like the real call beside it is the one that stays', async () => {
    const r = await answered(`The form is:\n${fence(block())}\nNow reading.\n${block()}`, { form: 'sdk' });
    expect(r.toolCalls).toHaveLength(1);
    expect(r.content).toBe(`The form is:\n${fence(block())}\nNow reading.`);
  });

  it('a pipe call whose argument holds a code block gets the whole argument', async () => {
    const note = '# Notes\n```\nnpm ci\n```\nend';
    const r = await answered(`Saving it.\n<|tool_call>call:file_read(arg="${note}")<tool_call|>`);
    expect(r.toolCalls.map((c) => c.arguments)).toEqual([{ arg: note }]);
  });

  it('a sentence naming the tag does not unfence the example after it', async () => {
    const text = `Use the <tool_call> tag:\n${fence(block())}`;
    expect((await answered(text)).toolCalls).toEqual([]);
  });

  it.each([
    ['that is one fenced JSON block and nothing else', '```json\n{"name":"file_read","arguments":{"arg":"/y"}}\n```'],
    ['after words, though the model has called the normal way before', `Let me check.\n${block()}`],
    ['that is the whole answer in a fence', fence(block())],
    ['whose own arguments hold a code fence', `Saving it.\n<invoke name="file_read">\n<parameter name="arg">\n\`\`\`\nx\n\`\`\`\n</parameter>\n</invoke>`],
  ])('a call %s is run', async (_how, text) => {
    expect((await answered(text)).toolCalls.map((c) => c.name)).toEqual(['file_read']);
  });

  it('a fenced JSON call beside words stays in the answer, is held once, and the same call then runs', async () => {
    const text = 'For example:\n```json\n{"name":"file_read","arguments":{"arg":"/y"}}\n```';
    const r = await answered(text);
    expect(r.content).toBe(text);
    expect(r.streamed).toBe(text);
    const { runRefusalGates } = await import('../v2/steps/execute/refusal-gates.js');
    const turnCtx = { refusedOnceSigs: new Set<string>() };
    const gate = (result: Awaited<ReturnType<typeof answered>>) => runRefusalGates(
      { steerQueue: { fired: [] }, structuringToolCalledThisTurn: false, heavyLoadsThisTurn: 0, lastContextRatio: 0 } as never,
      result.toolCalls[0], { agentId: 'a-compatible', turnCtx, result } as never,
    ).refusal;
    expect(gate(r)?.content).toContain('make the call alone');
    expect(gate(await answered(text))).toBeNull();
  });

  it('a required reply written in a fence beside words is read', async () => {
    const r = await answered(`Here it is.\n${fence(block('reply', '{"text":"The door is open."}'))}`, { forced: true });
    expect(r.content).toBe('The door is open.');
  });
});
