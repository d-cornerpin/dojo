// A turn the engine starts for a due promise carries a person's conversation, the contact's or the owner's; a send
// on it to somebody else is filed with whoever got it, not with that person.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());

import { runMigrations } from '../../../db/migrations.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { sendsToAnotherPerson } from '../send-recipient.js';
import { freshReplyDb, setApproved, AGENT, OWNER, PERSON } from './helpers/reply-sender.js';

beforeEach(() => { freshReplyDb(runMigrations); });
afterEach(() => { endTurnContext(AGENT); });

const onAPromiseIn = (channel: 'sms' | 'phone' | 'dashboard', person: string, tool: string, to: string): boolean => {
  const provider = channel === 'dashboard' ? null : 'twilio';
  const conversationId = resolveOrCreateConversation(AGENT, { channel, provider, counterpartyId: person, threadRoot: null });
  openTurnContext(AGENT).root = { kind: 'ask', id: 'ask-1', sourceMessageId: null, conversationId };
  return sendsToAnotherPerson(AGENT, tool, { to, body: 'They still want Saturday, shall I say no?' });
};
const onTheContactsPromise = (to: string): boolean => onAPromiseIn('sms', PERSON, 'sms_send', to);

describe('a question to the owner on a due promise is not filed with the contact', () => {
  it('a text to the owner goes to another person', () => {
    expect(onTheContactsPromise(OWNER)).toBe(true);
  });

  it('a text to the contact stays theirs', () => {
    expect(onTheContactsPromise('(202) 555-0100')).toBe(false);
  });

  it('a text to a contact, on a promise made in the dashboard, is filed with the contact', () => {
    expect(onAPromiseIn('dashboard', 'owner', 'sms_send', PERSON)).toBe(true);
    expect(onAPromiseIn('dashboard', 'owner', 'sms_send', OWNER)).toBe(false);
  });

  it('the owner reached on another of their addresses is still the owner', () => {
    setApproved([{ address: OWNER, is_primary: true }, { address: 'owner@example.com', is_primary: true }] as never);
    expect(onAPromiseIn('phone', OWNER, 'imessage_send', 'owner@example.com')).toBe(false);
  });
});
