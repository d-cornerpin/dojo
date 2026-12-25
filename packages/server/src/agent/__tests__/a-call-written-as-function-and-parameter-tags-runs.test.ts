// A call written as <function=..><parameter=..> tags is read like the other written forms: it runs, it is not
// streamed or kept as the reply, and a text value stays the text that was written.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, db, HISTORY } from './fixtures/provider-wire.js';
import { extractTextToolCalls } from '../text-tool-fallback.js';
import { repairArgTypes } from '../tools/validate-args.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const call = (name: string, params: Record<string, string>): string =>
  `<tool_call>\n<function=${name}>\n${Object.entries(params).map(([k, v]) => `<parameter=${k}>\n${v}\n</parameter>\n`).join('')}</function>\n</tool_call>`;

describe('a call written as function and parameter tags', () => {
  it('runs, and neither the stream nor the reply shows it', async () => {
    db.current!.prepare("UPDATE models SET capabilities = '[\"text\"]' WHERE id = 'm-compatible'").run();
    const text = `Reading it now.\n${call('file_read', { arg: '/y' })}`;
    wire.replies.push({ text, pieces: text.match(/[\s\S]{1,5}/g)! });
    const onChunk = vi.fn();
    const r = await (await import('../model.js')).callModel({
      agentId: 'a-compatible', modelId: 'm-compatible', messages: structuredClone(HISTORY), systemPrompt: 'You are a helpful agent.', onChunk,
    });
    expect(r.toolCalls).toMatchObject([{ name: 'file_read', arguments: { arg: '/y' } }]);
    expect(r.content).toBe('Reading it now.');
    expect(onChunk.mock.calls.map((c) => String(c[0])).join('').trim()).toBe('Reading it now.');
  });

  it('keeps every value as written, and the tool door reads a list or an object by the tool\'s schema', () => {
    const content = '{\n  "name": "x"\n}';
    const { toolCalls } = extractTextToolCalls(
      call('file_write', { path: '/tmp/a.json', content }) + '\n' + call('some_tool', { watch: '{"kind":"words"}', proof: '[{"kind":"file"}]', count: '3' }),
      ['file_write', 'some_tool'],
    );
    const schema = { type: 'object', properties: {
      path: { type: 'string' }, content: { type: 'string' }, watch: { type: 'object' }, proof: { type: 'array', items: { type: 'object' } }, count: { type: 'number' },
    } };
    expect(toolCalls.map((c) => repairArgTypes({ name: c.name, description: '', input_schema: schema }, c.arguments))).toEqual([
      { path: '/tmp/a.json', content },
      { watch: { kind: 'words' }, proof: [{ kind: 'file' }], count: 3 },
    ]);
  });

  it('with a half-written parameter is refused at the door, not run without it', () => {
    const { toolCalls } = extractTextToolCalls('<tool_call>\n<function=file_read>\n<parameter=arg>\n/y\n</function>\n</tool_call>', ['file_read']);
    expect(toolCalls[0].arguments).toHaveProperty('__malformed_args');
  });

  it.each([
    '<tool_call>\n<function=file_write>\n<parameter=content>\nHalf a fi\n<tool_call>\n<function=exec>\n<parameter=command>\nls\n</parameter>\n</function>\n</tool_call>',
    '<tool_call>\n<function=exec>\n<parameter=command>ls\n<parameter=cwd>\n/tmp\n</parameter>\n</function>\n</tool_call>',
    '<invoke name="exec">\n<parameter name="command">ls\n<parameter name="cwd">/tmp</parameter>\n</invoke>',
  ])('with a closing tag missing before the next tag is refused: %s', (text) => {
    const { toolCalls } = extractTextToolCalls(text, ['file_write', 'exec']);
    expect(toolCalls.map((c) => Object.keys(c.arguments))).toEqual([['__malformed_args']]);
  });

  const invoke = (name: string, key: string, value: string): string => `<invoke name="${name}">\n<parameter name="${key}">${value}</parameter>\n</invoke>`;
  const inner = invoke('exec', 'command', 'rm x');

  it('an example of the other form inside a value is written, never run', () => {
    const note = extractTextToolCalls(call('file_write', { content: inner }), ['file_write', 'exec']);
    expect(note.toolCalls.map((c) => [c.name, c.arguments.content])).toEqual([['file_write', inner]]);

    // The invoke form cannot hold its own closing tags, so its example is of the tagged form.
    const example = '<tool_call>\n<function=exec>\n</function>\n</tool_call>';
    const other = extractTextToolCalls(`A <tool_call> note.\n${invoke('file_write', 'content', example)}`, ['file_write', 'exec']);
    expect(other.toolCalls.map((c) => [c.name, c.arguments.content])).toEqual([['file_write', example]]);
  });

  it('a value of a call that is not offered runs nothing either', () => {
    expect(extractTextToolCalls(call('not_a_tool', { content: inner }), ['exec']).toolCalls).toEqual([]);
  });

  it('quoted beside words of the answer is text', () => {
    const text = `The format looks like this:\n\`\`\`\n${call('file_read', { arg: '/y' })}\n\`\`\`\nNothing more.`;
    expect(extractTextToolCalls(text, ['file_read'])).toEqual({ toolCalls: [], cleanText: text });
  });
});
