// On a turn that answers a contact, the agent reads the name the owner saved for that number, not the number. A number
// with no saved name is shown as it is. Whole turns through `runV2Turn`.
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
import { recordInboundMeta, type InboundMeta } from '../inbound-channel.js';
import { stoppedAgents, stopFencedRuns } from '../../shared-state.js';
import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

const SAVED = '+12025550142';
const UNSAVED = '+12025550177';

beforeEach(() => {
  freshDesk(runMigrations);
  stoppedAgents.clear();
  stopFencedRuns.clear();
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: SAVED, name: 'Patron' }]));
  clearPlatformConfigCache();
});

/** What the model was sent on the turn that answers a text from this number. */
async function sentToTheModel(sender: string): Promise<string> {
  const conversationId = resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: 'imessage', counterpartyId: sender, threadRoot: null } as never);
  insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: 'Are we still on?', conversationId, channel: 'imessage', senderId: sender, authorized: true });
  recordInboundMeta('in-1', {
    channel: 'imessage', accountKind: 'agent', authorized: true, sender, recipientAddress: sender, chatType: 'dm', relation: 'known_contact',
  } as InboundMeta);
  model.script.push({ content: 'I will ask.' });
  db().prepare("UPDATE agents SET status = 'idle'").run();
  await runV2Turn(AGENT);
  return JSON.stringify(model.calls[0]);
}

describe('a contact\'s turn names them as the owner saved them', () => {
  it('uses the saved name where the sender is named and where the reply goes', async () => {
    const sent = await sentToTheModel(SAVED);

    expect(sent).toContain('Who sent this: **Patron**');
    expect(sent).toContain('Your written reply goes to **Patron**');
    expect(sent).not.toContain(`**${SAVED}**`);
  });

  it('shows the number when no name is saved for it', async () => {
    expect(await sentToTheModel(UNSAVED)).toContain(`Who sent this: **${UNSAVED}**`);
  });
});
