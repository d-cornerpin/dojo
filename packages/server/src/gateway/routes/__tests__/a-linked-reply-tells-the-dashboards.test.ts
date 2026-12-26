// A reply linked to a message shows as "You replied" in Activity on every open dashboard; an unlinked one changes nothing there.
import { expect, it, vi } from 'vitest';

const frames = vi.hoisted(() => [] as string[]);
vi.mock('../../../db/connection.js', async () => (await import('../../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../ws.js', () => ({ broadcast: (e: { type: string }) => { frames.push(e.type); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'queued' }) }));
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { submitUserMessage } from '../chat.js';
import { seedReplies } from './helpers/replies.js';

it.each([[null, 'asked', true], ['voice', 'asked', true], [null, undefined, false]] as const)('sent by %s, linked to %s: %s', async (source, replyTo, told) => {
  seedReplies();
  frames.length = 0;
  expect((await submitUserMessage('primary', 'Yes, book it', undefined, source, undefined, replyTo)).ok).toBe(true);
  expect(frames.includes('activity:changed')).toBe(told);
});
