// What the agent sent a contact lately is found by their address, never by the name saved for them: another person may
// be saved under the same name, and so may another agent. Whole turns through `runV2Turn`.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { recordDelivery } from '../deliveries.js';
import { recordInboundMeta, type InboundMeta } from '../inbound-channel.js';
import { stoppedAgents, stopFencedRuns } from '../../shared-state.js';
import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

const SENDER = '+12025550142';
const NAMESAKE = '+12025550177';
const HEAD = 'Your most recent message to Tutor';

beforeEach(() => {
  freshDesk(runMigrations);
  stoppedAgents.clear();
  stopFencedRuns.clear();
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: SENDER, name: 'Tutor' }]));
  clearPlatformConfigCache();
});

/** A send that is on record with its words, filed under no conversation of the sender's. */
function sent(channel: string, recipientId: string, words: string): void {
  db().prepare("INSERT INTO tool_receipts (id, agent_id, tool, tier, basis, turn_number, sent_text, conv_key, verified, recipient, created_at) VALUES ('r-1', ?, 'imessage_send', 1, 'provider-id', 1, ?, 'k', 1, 'Tutor', datetime('now'))")
    .run(AGENT, words);
  recordDelivery({ agentId: AGENT, tool: 'imessage_send', channel, recipientId, recipientDisplay: 'Tutor', receiptId: 'r-1', outcome: 'delivered' });
}

/** What the model was sent on the turn that answers a text from SENDER. */
async function sentToTheModel(): Promise<string> {
  const conversationId = resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: 'imessage', counterpartyId: SENDER, threadRoot: null } as never);
  insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: 'Are we still on?', conversationId, channel: 'imessage', senderId: SENDER, authorized: true });
  recordInboundMeta('in-1', {
    channel: 'imessage', accountKind: 'agent', authorized: true, sender: SENDER, recipientAddress: SENDER, chatType: 'dm', relation: 'known_contact',
  } as InboundMeta);
  model.script.push({ content: 'I will ask.' });
  db().prepare("UPDATE agents SET status = 'idle'").run();
  await runV2Turn(AGENT);
  return JSON.stringify(model.calls[0]);
}

describe('a contact\'s turn quotes only what was sent to their address', () => {
  it('quotes a text to their own address', async () => {
    sent('imessage', SENDER.slice(2), 'Your results are in.');

    expect(await sentToTheModel()).toContain(HEAD);
  });

  it('does not quote a text to another person of the same name', async () => {
    db().prepare("INSERT INTO contacts (id, display_name, phones) VALUES ('c-namesake', 'Tutor', ?)").run(JSON.stringify([NAMESAKE]));
    sent('imessage', NAMESAKE, 'Your results are in.');

    expect(await sentToTheModel()).not.toContain(HEAD);
  });

  it('does not quote a message to an agent of the same name', async () => {
    sent('a2a', 'agent-7', 'Draft the lesson plan.');

    expect(await sentToTheModel()).not.toContain(HEAD);
  });
});
