// An assistant turn that asked a tool nothing answered must still send the words it said: the shared
// pairing repair strips the call alone, so the OpenAI request keeps the text and carries no orphan call
// and no `tool` message without its call.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, bodyOf } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

type SentMessage = { role: string; content?: unknown; tool_calls?: Array<{ id?: string }> };

/** An assistant turn holding an answer plus one tool call nothing answers, then the user's next message. */
const UNANSWERED_CALL = [
  { role: 'user' as const, content: 'Where is the report?' },
  { role: 'assistant' as const, content: [
    { type: 'text', text: 'The report is in your Documents folder.' },
    { type: 'tool_use', id: 'call_orphan', name: 'file_read', input: { arg: '/x' } },
  ] },
  { role: 'user' as const, content: 'Thanks.' },
];

describe('an unanswered tool call never costs the OpenAI door an answer', () => {
  it('the assistant words travel, its unanswered call does not, and no tool message is left without a call', async () => {
    await callOn('compatible', false, UNANSWERED_CALL);
    const messages = (bodyOf(0) as { messages: SentMessage[] }).messages;

    expect(JSON.stringify(messages), 'the assistant answer is in the request').toContain('The report is in your Documents folder.');
    expect(messages.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id)), 'no call nothing answers').toEqual([]);
    expect(messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id), 'no tool message without its call').toEqual([]);
  });
});
