// The owner's wait line appears only when the reset lands two minutes or more after the request was first served:
// a shorter wait the agent will clear on its own is not worth a line, a longer one names the time of the next try.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
const wake = vi.hoisted(() => vi.fn(async () => 'ran'));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: wake }) }));

import { runMigrations } from '../../db/migrations.js';
import { freshReplyDb, testDb, AGENT, T0 } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { contactAsks, servedBy, turnEnds } from './helpers/a-request-handed-back.js';

const ownerLines = (): Array<{ content: string }> => testDb()
  .prepare("SELECT content FROM messages WHERE id LIKE 'park-note:%' ORDER BY rowid").all() as Array<{ content: string }>;

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  freshReplyDb(runMigrations);
  contactAsks('m-1');
  servedBy('m-1', 1);
});
afterEach(() => { vi.useRealTimers(); });

describe('the wait line needs a reset two minutes after first service', () => {
  it('a reset 119 s after the request was first served writes no line in the owner chat', async () => {
    turnEnds(1, 'provider_error', { retryAt: T0 + 119_000 });
    await vi.advanceTimersByTimeAsync(119_000);
    expect(ownerLines()).toEqual([]);
  });

  it('a reset 121 s after first service writes exactly one line naming the time', async () => {
    turnEnds(1, 'provider_error', { retryAt: T0 + 121_000 });
    await vi.waitFor(() => expect(ownerLines()).toHaveLength(1));
    expect(ownerLines()[0].content).toMatch(new RegExp(`^Dojo: ${AGENT}'s AI provider is not answering right now; the next try is about \\d{1,2}:\\d{2}`));
  });
});
