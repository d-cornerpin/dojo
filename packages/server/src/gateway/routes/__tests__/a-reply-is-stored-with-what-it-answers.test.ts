// A message sent as a reply keeps his words as typed and carries the reference the chat draws its quote from.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'queued' }) }));
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { seedReplies, send, row } from './helpers/replies.js';

seedReplies();

describe('a reply', () => {
  it('is stored with the message it answers, and comes back so in the history', async () => {
    const { status, id } = await send('primary', { content: 'Yes, book it', replyTo: 'asked' });
    expect(status).toBe(200);
    const stored = row(id!);
    expect(stored.content).toBe('Yes, book it');
    expect(JSON.parse(stored.inbound_meta!).replyTo).toEqual({ id: 'asked', at: 1_760_000_000_000, text: 'Shall I book the "early" train?', from: null });
  });
});
