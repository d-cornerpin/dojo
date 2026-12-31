// A contact is answered and nothing told the owner: the agent is asked once, in a turn of its own, whether they need to
// know. Whole turns through `runV2Turn`.

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../../../db/connection.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).connectionMock());
vi.mock('../../../../model.js', async (orig) => (await import('../../../__tests__/helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../../../tools/index.js', async (orig) => (await import('../../../__tests__/helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../../../runtime.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../../../memory/assembler.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../../../memory/embeddings.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../../../logger.js', async () => (await import('../../../__tests__/helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../../../loop.js';
import { recordDelivery, resolvePendingDelivery } from '../../../deliveries.js';
import { outboundIntentForTool, recordAtDoor, withOutboundAsync } from '../../../outbound.js';
import { recordInboundMeta, type InboundMeta } from '../../../inbound-channel.js';
import { getPendingEngineEvent } from '../../../counterparty.js';
import { stoppedAgents, stopFencedRuns } from '../../../../shared-state.js';
import { transition } from '../../../../../work/store.js';
import { runMigrations } from '../../../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../../../config/platform.js';
import { createContact } from '../../../../../contacts/store.js';
import { resolveOrCreateConversation } from '../../../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../../../work/ask-title.js';
import { AGENT, db, freshDesk, model } from '../../../__tests__/helpers/scripted-turn.js';

const OWNER = '+12025550100';
const CONTACT = '+12025550142';
const WORDS = 'Can you call me? I am at the clinic.';

beforeEach(() => {
  freshDesk(runMigrations);
  stoppedAgents.clear();
  stopFencedRuns.clear();
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Sam', is_primary: true }, { address: CONTACT, name: 'Patron' }]));
  clearPlatformConfigCache();
});

function arrives(meta: Partial<InboundMeta> = {}, sender = CONTACT, id = 'in-1'): void {
  const channel = meta.channel ?? 'imessage';
  const conversationId = resolveOrCreateConversation(AGENT, { channel, provider: channel, counterpartyId: sender, threadRoot: null } as never);
  insertInboundMessageIfAbsent({ id, agentId: AGENT, role: 'user', content: WORDS, conversationId, channel, senderId: sender, authorized: true });
  recordInboundMeta(id, {
    channel, accountKind: 'agent', authorized: true, sender, recipientAddress: sender, chatType: 'dm',
    relation: sender === OWNER ? 'owner' : 'known_contact', ...meta,
  } as InboundMeta);
}

async function turn(...script: typeof model.script): Promise<void> {
  model.script.push(...script);
  db().prepare("UPDATE agents SET status = 'idle'").run();
  await runV2Turn(AGENT);
}

const questions = () => db().prepare("SELECT content FROM messages WHERE origin_intent = 'owner_should_know'")
  .all() as Array<{ content: string }>;
const queued = () => (db().prepare("SELECT recipient_id AS r FROM deliveries WHERE tool = 'auto-route'").all() as Array<{ r: string }>).map((d) => d.r);
const reply = { content: 'I am here to help.' };

/** A tool round whose call leaves the delivery row the real tool would have left. */
const sends = (tool: string, channel: string, recipientId?: string) => ({
  toolCalls: [{ id: 'c1', name: tool, arguments: {} }],
  during: () => { recordDelivery({ agentId: AGENT, tool, channel, recipientId, outcome: 'delivered' } as never); },
});

/** A send by the agent's own tool, recorded by the real send door. */
const texts = (to: string, what: Record<string, string> = { message: 'On it.' }) => ({
  toolCalls: [{ id: 'c2', name: 'imessage_send', arguments: {} }],
  during: () => {
    void withOutboundAsync(outboundIntentForTool(AGENT, 'imessage_send', { to, ...what }, null)!,
      async () => recordAtDoor({ channel: 'imessage', outcome: 'delivered' }));
  },
});

/** A mail by the agent's own tool, recorded by the real send door. */
const mails = (to: string) => ({
  toolCalls: [{ id: 'c3', name: 'gmail_send', arguments: {} }],
  during: () => {
    void withOutboundAsync(outboundIntentForTool(AGENT, 'gmail_send', { to, subject: 'Re', body: 'On it.' }, null)!,
      async () => recordAtDoor({ channel: 'email', outcome: 'delivered' }));
  },
});

describe('a contact was answered and nothing told the owner', () => {
  it('queues the reply once and leaves one question holding the contact\'s words', async () => {
    arrives();
    await turn(reply);

    expect(queued()).toEqual([CONTACT]);
    expect(questions()).toHaveLength(1);
    expect(questions()[0].content).toContain(`"${WORDS}" You have answered Patron.`);
  });

  it('asks when the answer went by the agent\'s own send tool', async () => {
    arrives();
    await turn(texts(CONTACT), { content: '[no-reply]' });

    expect(questions()).toHaveLength(1);
  });

  it('asks when the answer was only a file', async () => {
    arrives();
    await turn(texts(CONTACT, { file_path: '/tmp/insurance-card.jpg' }), { content: '[no-reply]' });

    expect(db().prepare("SELECT outcome, payload_json AS words FROM deliveries WHERE tool = 'imessage_send'").all())
      .toEqual([{ outcome: 'delivered', words: null }]);
    expect(questions()).toHaveLength(1);
  });

  it('asks when the answer went by another route, here mail to the address on their contact card', async () => {
    createContact({ displayName: 'Patron', phones: [CONTACT], emails: ['patron@example.com'] }, null);
    arrives();
    await turn(mails('patron@example.com'), { content: '[no-reply]' });

    expect(questions()).toHaveLength(1);
  });

  it('asks once for a request that is answered over two turns', async () => {
    arrives();
    await turn(reply);
    await turn({ content: '[no-reply]' });   // the question's turn
    // The request goes on, as one held on its job or its helpers does.
    const sent = db().prepare("SELECT id FROM deliveries WHERE tool = 'auto-route'").get() as { id: string };
    resolvePendingDelivery(sent.id, { outcome: 'delivered' });
    const ask = db().prepare("SELECT id, result_delivery_id AS d FROM work WHERE kind = 'ask'").get() as { id: string; d: string };
    transition(ask.id, { to: 'open', by: 'engine', actorId: 'test', expectedState: 'done', evidenceRef: ask.d, clearResultDelivery: true, reason: 'its job delivers later' });
    await turn({ content: 'Here is what I found.' });

    expect(queued()).toEqual([CONTACT, CONTACT]);
    expect(questions()).toHaveLength(1);
  });

  it('serves the question in a turn of its own that sends the contact nothing and asks no second time', async () => {
    arrives();
    await turn(reply);
    await turn({ content: 'Patron is at the clinic and asks for a call.' });

    expect(getPendingEngineEvent(AGENT, { pure: true })).toBeNull();
    expect(model.calls).toHaveLength(2);
    expect(queued()).toEqual([CONTACT]);
    expect(questions()).toHaveLength(1);
  });
});

describe('no question', () => {
  it.each([
    ['the turn raised it to the owner', sends('raise', 'dashboard')],
    ['the turn texted the owner', sends('imessage_send', 'imessage', OWNER)],
  ])('when %s', async (_name, telling) => {
    arrives();
    await turn(telling, reply);

    expect(questions()).toEqual([]);
  });

  it.each<[string, Partial<InboundMeta>, string]>([
    ['the owner wrote', {}, OWNER],
    ['it was a phone call', { channel: 'phone', phoneCallSid: 'CA1', phoneFromNumber: CONTACT }, CONTACT],
    ['another Dojo agent wrote', { senderIsAgent: true }, CONTACT],
  ])('when %s', async (_name, meta, sender) => {
    arrives(meta, sender);
    await turn(reply);

    expect(model.calls).toHaveLength(1);
    expect(questions()).toEqual([]);
  });

  it('when only someone else was texted and the contact got nothing', async () => {
    arrives();
    await turn(texts('+12025550177'), { content: '[no-reply]' });

    expect(questions()).toEqual([]);
  });

  it('when the mail went to someone else', async () => {
    createContact({ displayName: 'Patron', phones: [CONTACT], emails: ['patron@example.com'] }, null);
    arrives();
    await turn(mails('supplier@example.com'), { content: '[no-reply]' });

    expect(questions()).toEqual([]);
  });

  it('when an earlier turn on the same request told the owner', async () => {
    arrives();
    await turn(sends('raise', 'dashboard'), { during: () => { throw Object.assign(new Error('503 upstream'), { status: 503 }); } });
    db().prepare("UPDATE work SET next_attempt_at = NULL WHERE kind = 'ask'").run();
    await turn(reply);

    expect(queued()).toEqual([CONTACT]);
    expect(questions()).toEqual([]);
  });

  it('when the contact got no answer', async () => {
    arrives();
    await turn({ content: '[no-reply]' });

    expect(queued()).toEqual([]);
    expect(questions()).toEqual([]);
  });

  it('is left to serve after a Stop in a later turn', async () => {
    arrives();
    await turn(reply);
    arrives({}, CONTACT, 'in-2');
    await turn({ ...reply, during: () => { stoppedAgents.add(AGENT); } });

    expect(getPendingEngineEvent(AGENT, { pure: true })).toBeNull();
  });

  it('is left to serve after a Stop in the contact\'s turn', async () => {
    arrives();
    await turn({ ...reply, during: () => { stoppedAgents.add(AGENT); } });

    expect(getPendingEngineEvent(AGENT, { pure: true })).toBeNull();
  });
});
