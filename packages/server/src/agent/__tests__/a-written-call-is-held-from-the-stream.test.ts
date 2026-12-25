// From an opening call tag the stream is held: a call that is read is never shown or spoken, the words beside it
// are, and a block that was not taken as a call arrives whole when the answer ends.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => {
  const fake = (await import('./fixtures/provider-wire.js')).fakeSdkModule();
  return {
    ...fake,
    // The subscription streams what it was scripted to say, then reads the call from the text as the real one does.
    callAnthropicViaSdk: async (p: { onChunk?: (t: string) => void; tools: Array<{ name: string }> }) => {
      const { wire } = await import('./fixtures/provider-wire.js');
      const { parseToolCallsFromText } = await import('../text-tool-fallback.js');
      const reply = wire.sdkReplies.shift() as { text: string; pieces: string[] };
      for (const piece of reply.pieces) p.onChunk?.(piece);
      const { cleanText, toolCalls } = parseToolCallsFromText(reply.text, new Set(p.tools.map((t) => t.name)), 'sdk_tool_');
      return { content: cleanText, toolCalls, inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' };
    },
  };
});
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, db, HISTORY } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const BLOCK = '<tool_call>\n<name>file_read</name>\n<arguments>\n{"arg":"/y"}\n</arguments>\n</tool_call>';
type Form = 'compatible' | 'ollama' | 'sdk';

async function streamedBy(form: Form, text: string) {
  db.current!.prepare("UPDATE models SET capabilities = '[\"text\"]' WHERE id = ?").run(`m-${form}`);
  const pieces = text.match(/[\s\S]{1,5}/g)!;
  (form === 'sdk' ? wire.sdkReplies : wire.replies).push({ text, pieces });
  const onChunk = vi.fn();
  const result = await (await import('../model.js')).callModel({
    agentId: `a-${form}`, modelId: `m-${form}`, messages: structuredClone(HISTORY), systemPrompt: 'You are a helpful agent.', onChunk,
  });
  const sent = onChunk.mock.calls.map((c) => String(c[0]));
  return { result, streamed: sent.join(''), pieces: sent };
}

describe.each(['compatible', 'ollama', 'sdk'] as const)('a written call is held from the %s stream', (form) => {
  it('a call that is read never reaches the stream, and the words before it do', async () => {
    const { result, streamed } = await streamedBy(form, `Reading it now.\n${BLOCK}`);
    expect(result.toolCalls).toHaveLength(1);
    expect(streamed.trim()).toBe('Reading it now.');
  });

  it('words after the call arrive when the answer ends', async () => {
    const { streamed } = await streamedBy(form, `One moment.\n${BLOCK}\nThen I will tell you.`);
    expect(streamed).not.toContain('tool_call');
    expect(streamed).toContain('Then I will tell you.');
  });

  it('a block that is not a call reaches the stream whole', async () => {
    const text = `Like this: ${BLOCK.replace('file_read', 'not_a_tool')} and no more. 2 < 3`;
    const { result, streamed } = await streamedBy(form, text);
    expect(result.toolCalls).toEqual([]);
    expect(streamed).toBe(text);
  });
});

// The subscription runs only the tagged form, so the other forms are checked where the engine runs them.
const FORMS = {
  fenced: '```json\n{"name": "file_read", "arguments": {"arg": "/y"}}\n```',
  invoke: '<invoke name="file_read">\n<parameter name="arg">/y</parameter>\n</invoke>',
  minimax: '<minimax:tool_call>\n<invoke name="file_read">\n<parameter name="arg">/y</parameter>\n</invoke>\n</minimax:tool_call>',
  pipe: '<|tool_call>call:file_read(arg="/y")<tool_call|>',
  functionCall: '<function_call name="file_read" arguments=\'{"arg": "/y"}\' />',
};

describe.each(['compatible', 'ollama'] as const)('every written form is held from the %s stream', (form) => {
  it.each(Object.entries(FORMS).filter(([name]) => name !== 'fenced'))('the %s form never reaches the stream, and the words before it do', async (_name, block) => {
    const { result, streamed } = await streamedBy(form, `Reading it now.\n${block}`);
    expect(result.toolCalls).toHaveLength(1);
    expect(streamed.trim()).toBe('Reading it now.');
  });

  it('a fenced JSON call beside words may be an example, so the answer arrives whole', async () => {
    const text = `Reading it now.\n${FORMS.fenced}`;
    expect((await streamedBy(form, text)).streamed).toBe(text);
  });

  it('a fenced JSON call that is the whole answer never reaches the stream', async () => {
    const { result, streamed } = await streamedBy(form, FORMS.fenced);
    expect(result.toolCalls).toHaveLength(1);
    expect(streamed).toBe('');
  });

  it('an ordinary JSON block goes out as soon as it closes, and the words after it keep streaming', async () => {
    const text = 'Your file:\n```json\n{"name": "my-package", "version": "1.0.0"}\n```\nSave it as package.json and install.';
    const { streamed, pieces } = await streamedBy(form, text);
    expect(streamed).toBe(text);
    expect(pieces.at(-1)!.length).toBeLessThanOrEqual(5);
  });

  const README = '<invoke name="file_read">\n<parameter name="arg">\n# Title\n```\nnpm start\n```\nThe end.\n</parameter>\n</invoke>';
  const EXAMPLE = 'Like so:\n```xml\n<invoke name="not_a_tool">\n</invoke>\n```\n';

  it('a tag shown inside a code block that is no call arrives whole when the answer ends', async () => {
    const text = `${EXAMPLE}That is all there is to the format.`;
    expect((await streamedBy(form, text)).streamed).toBe(text);
  });

  it.each([
    ['inside a code fence that is the whole answer, its file text holding a code block', `\`\`\`xml\n${README}\n\`\`\``],
    ['after a json fence is only mentioned in the words', `Writing it, no \`\`\`json needed.\n${README}`],
  ])('a call that runs is never shown: %s', async (_where, text) => {
    const { result, streamed } = await streamedBy(form, text);
    expect(result.toolCalls).toHaveLength(1);
    expect(streamed).not.toMatch(/npm start|The end|"arguments"/);
  });

  it('words after a real call are not lost when an example of the tag came first', async () => {
    const { streamed } = await streamedBy(form, `${EXAMPLE}${FORMS.invoke}\nI will tell you what it says.`);
    expect(streamed).toContain('I will tell you what it says.');
  });

  it.each([
    'Here:\n```json\n{"name": "file_read", "argu',
    'Here: <invoke name="file_read">\n<parameter name="arg">/y',
    'Run `ls` and then ``',
  ])('an answer cut off in the middle loses nothing: %s', async (text) => {
    expect((await streamedBy(form, text)).streamed).toBe(text);
  });
});
