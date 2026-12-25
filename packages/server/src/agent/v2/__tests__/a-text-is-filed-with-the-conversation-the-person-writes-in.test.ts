// A person who texts has one conversation: what is sent to them is filed in it, however their number is written,
// and a text sent first opens the one their answer lands in.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());

import { runMigrations } from '../../../db/migrations.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { conversationFor } from '../deliveries.js';
import { freshReplyDb, AGENT, PERSON } from './helpers/reply-sender.js';

const theirs = () => resolveOrCreateConversation(AGENT, { channel: 'sms', provider: 'twilio', counterpartyId: PERSON, threadRoot: null });
const sentTo = (recipientId: string) => conversationFor({ agentId: AGENT, tool: 'sms-door', channel: 'sms', recipientId, outcome: 'delivered' });

beforeEach(() => { freshReplyDb(runMigrations); });

describe('a text is filed with the conversation the person writes in', () => {
  it('files a send in the conversation their texts came into', () => {
    const inbound = theirs();
    expect(sentTo('(202) 555-0100')).toBe(inbound);
  });

  it('opens the same conversation their answer will land in when the agent writes first', () => {
    const first = sentTo(PERSON);
    expect(theirs()).toBe(first);
  });
});
