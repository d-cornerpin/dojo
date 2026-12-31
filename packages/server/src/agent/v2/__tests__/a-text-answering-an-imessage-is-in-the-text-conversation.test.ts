// A contact asks by iMessage and the agent answers with a text to the same number: the next turn from a text of
// theirs is shown it among what was already sent in that conversation.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { runMigrations } = await import('../../../db/migrations.js');
const { resolveOrCreateConversation } = await import('../../../memory/conversations.js');
const { outboundIntentForTool, recordAtDoor, withOutboundAsync } = await import('../outbound.js');
const { readDeliveriesLaneRows } = await import('../../../memory/deliveries-lane.js');

const AGENT = 'agent-texter';
const SITTER = '+12025550142';
const OTHER = '+12025550177';

const conversation = (channel: string, counterpartyId: string): string =>
  resolveOrCreateConversation(AGENT, { channel, provider: channel === 'sms' ? 'twilio' : channel, counterpartyId, threadRoot: null } as never)!;

/** A send by the agent's own tool under the turn's conversation, recorded by the real send door. */
const sends = (tool: string, channel: 'sms' | 'imessage', to: string, words: string, conversationId: string | null) =>
  withOutboundAsync(outboundIntentForTool(AGENT, tool, { to, body: words, message: words }, conversationId)!,
    async () => recordAtDoor({ channel, outcome: 'delivered' }));

describe('a text that answered an iMessage', () => {
  it('is shown in the text conversation of that number, and another number\'s text is not', async () => {
    runMigrations();
    const imessage = conversation('imessage', SITTER);
    const sms = conversation('sms', SITTER);
    await sends('sms_send', 'sms', SITTER, 'The key is under the mat.', imessage);
    await sends('sms_send', 'sms', OTHER, 'Your order shipped.', null);
    await sends('imessage_send', 'imessage', SITTER, 'By iMessage only.', imessage);
    await sends('sms_send', 'sms', SITTER, 'Thanks again.', sms);

    const shown = readDeliveriesLaneRows({ agentId: AGENT, conversationId: sms, counterpartyName: 'Sitter', recipientHints: [], ownerTurn: false, alreadyVisible: () => false })
      .map((d) => d.sentText);

    expect(shown.sort()).toEqual(['Thanks again.', 'The key is under the mat.']);
  });
});
