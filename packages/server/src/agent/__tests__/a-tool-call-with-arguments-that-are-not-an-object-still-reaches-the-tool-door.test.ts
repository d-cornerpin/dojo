// A weak model writes a tool call's arguments as `null`, or as JSON that is not an object. The call
// still reaches the tool door: `null` arguments mean no arguments ({}), and any other non-object is
// unreadable arguments, marked `__malformed_args` the way a parse failure is. Fake data only.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire } from './fixtures/provider-wire.js';
import { parseToolCallsFromText } from '../text-tool-fallback.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('a tool call whose arguments are not an object still reaches the tool door', () => {
  it('a call with `null` arguments text comes back with no arguments', async () => {
    wire.replies.push({ toolCalls: [{ name: 'file_read', args: 'null' }] });
    const r = await callOn('compatible', false);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].arguments).toEqual({});
  });

  it('a call with `[1,2]` arguments text comes back with the malformed marker', async () => {
    wire.replies.push({ toolCalls: [{ name: 'file_read', args: '[1,2]' }] });
    const r = await callOn('compatible', false);
    expect(r.toolCalls[0].arguments).toEqual({ __malformed_args: '[1,2]' });
  });

  it('a call with an ordinary object of arguments is unchanged', async () => {
    wire.replies.push({ toolCalls: [{ name: 'file_read', args: '{"arg":"/y"}' }] });
    const r = await callOn('compatible', false);
    expect(r.toolCalls[0].arguments).toEqual({ arg: '/y' });
  });

  it('a text `<tool_call>` block whose arguments are `null` gives no arguments', () => {
    const close = ['</', 'tool_call', '>'].join('');
    const { toolCalls } = parseToolCallsFromText(`Doing it. <tool_call><name>file_read</name><arguments>null</arguments>` + close, new Set(['file_read']), 'text_tool_');
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0].arguments).toEqual({});
  });
});
