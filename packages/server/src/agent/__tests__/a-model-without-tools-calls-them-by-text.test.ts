// A model whose known abilities lack tools gets the tool list in its instructions and its written calls are read
// back; an unknown ability list stays on the structured path.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire, db, bodyOf } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const abilities = (list: string, model = 'm-compatible'): void => {
  db.current!.prepare('UPDATE models SET capabilities = ? WHERE id = ?').run(list, model);
};
const systemText = (): string => {
  const first = (bodyOf(0).messages as Array<{ content: unknown }>)[0];
  return typeof first.content === 'string' ? first.content : JSON.stringify(first.content);
};

describe('a model without tools calls them by text', () => {
  it('a text-only model is sent no tools field and reads the tool list in its instructions', async () => {
    abilities('["text"]');
    await callOn('compatible', false);
    expect(bodyOf(0)).not.toHaveProperty('tools');
    expect(systemText()).toContain('## Available Tools');
    expect(systemText()).toContain('### file_read');
  });

  it('a call the text-only model writes is read back as a call', async () => {
    abilities('["text"]');
    wire.replies.push({ text: 'Reading.\n<tool_call>\n<name>file_read</name>\n<arguments>\n{"arg":"/y"}\n</arguments>\n</tool_call>' });
    const r = await callOn('compatible', false);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0]).toMatchObject({ name: 'file_read', arguments: { arg: '/y' } });
    expect(r.toolCalls[0].id.startsWith('text_tool_')).toBe(true);
    expect(r.content).toBe('Reading.');
  });

  it('a required reply on a text-only model goes as an ordinary call', async () => {
    abilities('["text"]');
    await callOn('compatible', true);
    expect(bodyOf(0)).not.toHaveProperty('tools');
    expect(bodyOf(0)).not.toHaveProperty('tool_choice');
  });

  it('a written call to a tool that was not offered stays in the words', async () => {
    abilities('["text"]');
    const block = '<tool_call>\n<name>not_a_tool</name>\n<arguments>\n{}\n</arguments>\n</tool_call>';
    wire.replies.push({ text: `Hm.\n${block}` });
    const r = await callOn('compatible', false);
    expect(r.toolCalls).toEqual([]);
    expect(r.content).toContain(block);
  });

  it('an unknown ability list stays on the structured path', async () => {
    abilities('[]');
    await callOn('compatible', false);
    expect(Array.isArray(bodyOf(0).tools)).toBe(true);
    expect(systemText()).not.toContain('## Available Tools');
  });

  it('on Ollama a text-only model is sent no tools field and reads the tool list in its instructions', async () => {
    abilities('["text"]', 'm-ollama');
    await callOn('ollama', false);
    expect(wire.http[0].url.startsWith('/api/chat')).toBe(true);
    expect(bodyOf(0)).not.toHaveProperty('tools');
    expect(systemText()).toContain('## Available Tools');
    expect(systemText()).toContain('### file_read');
  });

  it('on Ollama a call the text-only model writes is read back as a call', async () => {
    abilities('["text"]', 'm-ollama');
    wire.replies.push({ text: 'Reading.\n<tool_call>\n<name>file_read</name>\n<arguments>\n{"arg":"/y"}\n</arguments>\n</tool_call>' });
    const r = await callOn('ollama', false);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0]).toMatchObject({ name: 'file_read', arguments: { arg: '/y' } });
    expect(r.toolCalls[0].id.startsWith('text_tool_')).toBe(true);
    expect(r.content).toBe('Reading.');
  });
});
