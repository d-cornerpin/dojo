// A turn's final words repeat its start line, its early answer or both. The start line is not the answer then: when the
// early answer fails for good, the request is not done.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { queueReply, resolvePendingDelivery } from '../deliveries.js';
import { freshReplyDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { claimedAsk } from './helpers/owner-stop.js';
import { CONV, askRow, endTurn, turnRow } from './helpers/text-request.js';

beforeEach(() => { freshReplyDb(runMigrations); });

const sent = (text: string, kind: 'start-line' | 'reply'): string => queueReply({
  agentId: AGENT, turnNumber: 1, root: { kind: 'ask', id: 'msg-1', sourceMessageId: 'msg-1', conversationId: CONV },
  text, address: { channel: 'imessage', to: PERSON }, kind,
})!.id;

describe('an early answer that fails for good', () => {
  it.each([['both', 'Looking now. It is on Friday.'], ['the early answer alone', 'It is on Friday.'], ['the start line alone', 'Looking now.']])('leaves the request not done when the reply repeats %s', async (_name, reply) => {
    const ask = claimedAsk('msg-1', CONV, 1);
    turnRow(1);
    resolvePendingDelivery(sent('Looking now.', 'start-line'), { outcome: 'delivered' });
    const early = sent('It is on Friday.', 'reply');
    await endTurn(1, reply);
    resolvePendingDelivery(early, { outcome: 'failed', detail: 'no such number' });
    expect(askRow(ask).state).toBe('failed');
  });

  it('a start line that is the whole reply is still the answer (guard)', async () => {
    const ask = claimedAsk('msg-1', CONV, 1);
    turnRow(1);
    resolvePendingDelivery(sent('Paris.', 'start-line'), { outcome: 'delivered' });
    await endTurn(1, 'Paris.');
    expect(askRow(ask).state).toBe('done');
  });
});
