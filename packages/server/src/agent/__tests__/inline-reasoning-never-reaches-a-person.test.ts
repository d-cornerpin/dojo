import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { thinkTagSplitter } from '../think-tags.js';
import { useProviderWire, wire, HISTORY } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

async function callWith(form: 'compatible' | 'ollama', reply: string, pieces?: string[]) {
  wire.replies.push({ text: reply, pieces });
  const onChunk = vi.fn();
  const result = await (await import('../model.js')).callModel({
    agentId: `a-${form}`, modelId: `m-${form}`, messages: structuredClone(HISTORY), systemPrompt: 'You are a helpful agent.', onChunk,
  });
  return { result, streamed: onChunk.mock.calls.map((c) => String(c[0])).join('') };
}

function run(chunks: string[]) {
  const s = thinkTagSplitter();
  const parts = chunks.map((c) => s.push(c));
  const end = s.end();
  const text = parts.map((p) => p.text).join('') + end.text;
  const thinking = parts.map((p) => p.thinking).join('') + end.thinking;
  return { text, thinking, answer: end.answer, released: [...parts.map((p) => p.text), end.text] };
}

describe('inline reasoning is split from the answer', () => {
  it('splits at every position without leaking reasoning or a tag', () => {
    const whole = '<think>plan</think>Hello';
    for (let i = 0; i <= whole.length; i++) {
      const r = run([whole.slice(0, i), whole.slice(i)]);
      expect(r.text).toBe('Hello');
      expect(r.thinking).toBe('plan');
      expect(r.answer).toBe('Hello');
      for (const t of r.released) { expect(t).not.toContain('<'); expect(t).not.toContain('plan'); }
    }
  });

  it('drops white space after the closing tag, even in a later chunk', () => {
    const r = run(['<thinking>some plan here</thinking>', '\n\n', 'Hi there']);
    expect(r.text).toBe('Hi there');
    expect(r.thinking).toBe('some plan here');
  });

  it('treats a think tag in the middle of an answer as answer text', () => {
    const r = run(['The answer is <think>x fine']);
    expect(r.text).toBe('The answer is <think>x fine');
    expect(r.thinking).toBe('');
    expect(r.answer).toBe('The answer is <think>x fine');
  });

  it('treats a reply still inside the tag as all thinking, and a short reply as text', () => {
    const open = run(['<think>never ', 'closed at all']);
    expect(open.text).toBe('');
    expect(open.thinking).toBe('never closed at all');
    expect(open.answer).toBe('');
    const tiny = run(['<think>', 'ok']);
    expect(tiny).toMatchObject({ text: '', thinking: 'ok', answer: '' });
    expect(run(['<think>'])).toMatchObject({ text: '', thinking: '', answer: '' });
    const short = run(['abc', 'def']);
    expect(short.text).toBe('abcdef');
    expect(short.answer).toBe('abcdef');
  });

  it('keeps only what follows the last closing tag when no opening tag came', () => {
    const r = run(['I plan this out first.</think>', 'Result']);
    expect(r.answer).toBe('Result');
    expect(r.thinking).toBe('I plan this out first.');
  });
});

describe('one reply never changes how the next is split', () => {
  it('splits a closing-only reply the same after another reply ran', () => {
    const alone = run(['Plan it.</think>', 'Result']);
    run(['<think>a much longer plan than the next reply has</think>Hello']);
    expect(run(['Plan it.</think>', 'Result'])).toEqual(alone);
  });
});

describe('a model that closes a tag it never opened', () => {
  const reply = 'Private working first.' + '<' + '/think>' + 'Result';

  it('once seen, streams none of its working at any split, on either connection', async () => {
    for (const form of ['compatible', 'ollama'] as const) {
      await callWith(form, reply);
      for (let i = 0; i <= reply.length; i++) {
        const { result, streamed } = await callWith(form, reply, [reply.slice(0, i), reply.slice(i)]);
        expect(result.content).toBe('Result');
        expect(streamed).toBe('Result');
      }
      const quoting = reply + ' Write ' + OPEN + 'x' + CLOSE + ' here.';
      for (let i = 0; i <= quoting.length; i++) {
        const { result, streamed } = await callWith(form, quoting, [quoting.slice(0, i), quoting.slice(i)]);
        expect(result.content).toBe(quoting.slice(reply.indexOf('Result')));
        expect(streamed).toBe(result.content);
      }
      const plain = await callWith(form, 'No working this time.');
      expect(plain.result.content).toBe('No working this time.');
      expect(plain.streamed).toBe('No working this time.');
    }
  });
});

describe('the OpenAI-style connection', () => {
  it('stores an answer that quotes a whole tag pair, whole', async () => {
    const reply = 'Here is the sample:\n' + OPEN + 'plan' + CLOSE + '\nPaste it into the file.';
    const { result, streamed } = await callWith('compatible', reply);
    expect(result.content).toBe(reply);
    expect(streamed).toBe(reply);
  });

  it('returns the answer alone, keeps the reasoning apart and never streams it', async () => {
    const { result, streamed } = await callWith('compatible', '<think>plan</think>Hello');
    expect(result.content).toBe('Hello');
    expect(result.reasoningContent).toBe('plan');
    expect(streamed).toBe('Hello');
  });

  it('a reply that never closes the tag has empty content and the text as reasoning', async () => {
    const { result, streamed } = await callWith('compatible', '<think>still thinking here');
    expect(result.content).toBe('');
    expect(result.reasoningContent).toBe('still thinking here');
    expect(streamed).toBe('');
  });

  it('a short reply with no tag reaches the stream whole', async () => {
    const { result, streamed } = await callWith('compatible', 'Hi all');
    expect(streamed).toBe('Hi all');
    expect(result.content).toBe('Hi all');
  });
});

const OPEN = '<' + 'think' + '>';
const CLOSE = '<' + '/' + 'think' + '>';

describe('the reply split across stream pieces', () => {
  it('splits at every position through callModel', async () => {
    const whole = OPEN + 'plan' + CLOSE + 'Hello';
    for (const form of ['compatible', 'ollama'] as const) {
      for (let i = 0; i <= whole.length; i++) {
        const { result, streamed } = await callWith(form, whole, [whole.slice(0, i), whole.slice(i)]);
        expect(result.content).toBe('Hello');
        expect(streamed).toBe('Hello');
        if (form === 'compatible') expect(result.reasoningContent).toBe('plan');
      }
    }
  });
});

describe('the Ollama connection', () => {
  it('returns the answer alone and never streams the reasoning', async () => {
    const { result, streamed } = await callWith('ollama', '<think>plan</think>Hello');
    expect(result.content).toBe('Hello');
    expect(streamed).toBe('Hello');
  });

  it('a reply with only a closing tag stores only the text after it', async () => {
    const { result } = await callWith('ollama', 'I plan this out first.</think>Result');
    expect(result.content).toBe('Result');
  });

  it('a reply that never closes its tag has empty content and nothing streamed', async () => {
    const { result, streamed } = await callWith('ollama', OPEN + 'still thinking here');
    expect(result.content).toBe('');
    expect(streamed).toBe('');
    expect(result.reasoningContent).toBeFalsy();
  });
});
