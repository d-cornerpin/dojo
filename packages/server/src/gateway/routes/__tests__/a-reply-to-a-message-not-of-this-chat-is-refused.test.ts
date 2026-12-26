// A reply names a shown message of this chat's agent (the main agent's chat also an ended agent's). Anything else is
// refused in plain words and nothing is stored, so the text stays with the sender.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'queued' }) }));
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { seedReplies, send, row } from './helpers/replies.js';

seedReplies();

describe('a reply to something this chat does not hold', () => {
  it.each([
    ['primary', 'nobody-has-this'],
    ['primary', 'his-own'],
    ['primary', 'not-shown'],
    ['primary', 'from-a-working-helper'],
    ['helper', 'asked'],
    ['helper', 'from-an-ended-helper'],
  ])('in %s\'s chat, to %s, is refused', async (agent, replyTo) => {
    const { status, id, error } = await send(agent, { content: 'Yes', replyTo });
    expect([status, id]).toEqual([400, undefined]);
    expect(error).toBe('The message you are replying to cannot be answered in this chat.');
    expect(row('sent-' + agent + replyTo)).toBeUndefined();
  });
});
