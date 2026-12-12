// The owner's take-back on a message he sent while the agent was busy ends only that message's waiting ask: the
// bubble stays (the message is never deleted), and once the agent has started on it the press says so.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { takeBack } from '../call-off.js';
import { freshReplyDb, testDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { resolveOrCreateConversation } from '../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../ask-title.js';
import { askIdForMessage, claimAsk } from '../store.js';
import { insertMessageIfAbsent } from '../../memory/message-store.js';
import { standing } from '../../agent/v2/work-lineage.js';

const askState = (id: string): string | undefined =>
  (testDb().prepare('SELECT state FROM work WHERE id = ?').get(askIdForMessage(id)) as { state: string } | undefined)?.state;

/** An owner message the way the real dashboard door writes it (`gateway/routes/chat.ts`). */
const ownerMessage = (id: string): void => {
  const conversationId = resolveOrCreateConversation(AGENT, {
    channel: 'dashboard', provider: null, counterpartyId: 'owner', threadRoot: null,
  });
  insertInboundMessageIfAbsent({
    id, agentId: AGENT, role: 'user', content: 'Is the venue free on Friday?',
    channel: 'dashboard', senderId: 'owner', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
    conversationId,
  });
};

beforeEach(() => freshReplyDb(runMigrations));

describe('a take-back ends only a waiting request', () => {
  it('a message whose ask still waits is taken back: the ask is abandoned, the message stays, the standing is called off', () => {
    ownerMessage('m-1');
    expect(takeBack(AGENT, 'm-1')).toBe('taken-back');
    expect(askState('m-1')).toBe('abandoned');
    expect(testDb().prepare('SELECT id FROM messages WHERE id = ?').get('m-1')).toBeTruthy();
    expect(standing(askIdForMessage('m-1'))).toBe('called_off');
  });

  it('a second press says the agent has started on it', () => {
    ownerMessage('m-1');
    expect(takeBack(AGENT, 'm-1')).toBe('taken-back');
    expect(takeBack(AGENT, 'm-1')).toBe('started');
  });

  it('an ask the agent has claimed says started, and the claim stays', () => {
    ownerMessage('m-1');
    expect(claimAsk(askIdForMessage('m-1'), AGENT).kind).toBe('applied');
    expect(takeBack(AGENT, 'm-1')).toBe('started');
    expect(askState('m-1')).toBe('claimed');
  });

  it('another agent with this message id, or an unknown message id, is not found', () => {
    ownerMessage('m-1');
    expect(takeBack('agent-other', 'm-1')).toBe('not-found');
    expect(takeBack(AGENT, 'm-unknown')).toBe('not-found');
  });

  it('an assistant message is not found', () => {
    insertMessageIfAbsent({ id: 'a-1', agentId: AGENT, role: 'assistant', content: 'The venue is free.' });
    expect(takeBack(AGENT, 'a-1')).toBe('not-found');
  });
});