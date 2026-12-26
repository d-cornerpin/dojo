// Before a reply the agent reads one line naming the message it answers: its own, or an ended agent's by name. The
// line comes from the stored row, so it is the same on the next turn.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'queued' }) }));
vi.mock('../embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { seedReplies, send } from '../../gateway/routes/__tests__/helpers/replies.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { assembleContext } from '../assembler.js';
import { renderInstant } from '../message-stamp.js';

seedReplies();
doneDb().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
doneDb().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
                  VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
doneDb().prepare("UPDATE agents SET model_id = 'm'").run();

const read = async (): Promise<string> => JSON.stringify((await assembleContext('primary', 'm')).messages);

describe('the agent reading a reply', () => {
  it('sees which of its own messages it answers, right before the words', async () => {
    await send('primary', { content: 'Yes, book it', replyTo: 'asked' });
    const line = `In reply to your message of ${renderInstant(1_760_000_000_000)}: \\"Shall I book the 'early' train?\\"\\nYes, book it`;
    expect(await read()).toContain(line);
    expect(await read()).toContain(line);
  });

  it('sees whose message it was when that agent has ended', async () => {
    await send('primary', { content: 'Send it to me', replyTo: 'from-an-ended-helper' });
    expect(await read()).toContain(`About Mira's message of ${renderInstant(1_760_000_000_000)}: \\"The itinerary is ready\\"\\nSend it to me`);
  });
});
