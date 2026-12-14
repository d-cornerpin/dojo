// Every call a model sends leaves the door with an id the engine minted: two calls in one answer never share
// one, an id the model left empty is filled, and a call the model wrote as text keeps its `text_tool_` mark.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const MINTED = /^call_[0-9a-f]{24}$/;

describe('two calls never share an id', () => {
  it('two calls sent with the same id leave with two different ones', async () => {
    wire.replies.push({ toolCalls: [{ name: 'file_read', args: '{"arg":"/y"}', id: 'call_0' }, { name: 'web_fetch', args: '{"arg":"/z"}', id: 'call_0' }] });
    const r = await callOn('compatible', false);
    expect(r.toolCalls.map((t) => t.id)).toHaveLength(2);
    expect(new Set(r.toolCalls.map((t) => t.id)).size).toBe(2);
    for (const id of r.toolCalls.map((t) => t.id)) expect(id).toMatch(MINTED);
  });

  it('the same answer asked twice never repeats an id', async () => {
    const answer = { toolCalls: [{ name: 'file_read', args: '{"arg":"/y"}', id: 'call_0' }, { name: 'web_fetch', args: '{"arg":"/z"}', id: 'call_1' }] };
    wire.replies.push(answer, answer);
    const first = (await callOn('compatible', false)).toolCalls.map((t) => t.id);
    const second = (await callOn('compatible', false)).toolCalls.map((t) => t.id);
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    for (const id of second) expect(first).not.toContain(id);
  });

  it('a call sent with no id leaves with one', async () => {
    wire.replies.push({ toolCalls: [{ name: 'file_read', args: '{"arg":"/y"}', id: '' }] });
    const r = await callOn('compatible', false);
    expect(r.toolCalls.map((t) => t.id)).toHaveLength(1);
    expect(r.toolCalls[0].id).toMatch(MINTED);
  });

  it('a call the model wrote as text keeps the mark the text reader puts on it', async () => {
    const close = ['</', 'tool_call', '>'].join('');
    wire.replies.push({ text: '<tool_call><name>file_read</name><arguments>{"arg":"/y"}</arguments>' + close });
    const r = await callOn('compatible', false);
    expect(r.content).toBe('');
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].id).toMatch(/^text_tool_[0-9a-f]{12}$/);
  });
});
