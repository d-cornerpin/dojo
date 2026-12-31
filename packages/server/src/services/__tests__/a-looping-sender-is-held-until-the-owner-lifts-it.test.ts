// Two automatic senders can answer each other forever at the owner's expense. A person whose same message the agent
// has answered three times, and who sends it again with no word from the owner, is held: their messages wait for the
// agent's next turn, the owner gets one card, and his own next message lets them through. Alike messages nobody
// answered are updates, not a loop. Rows go in through the real inbound path and the real delivery writer.
// imsg/osascript are mocks; the inbound path is called directly, chat.db is never opened.
import { describe, it, expect, vi, beforeAll } from 'vitest';

const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
const handleMessageMock = vi.hoisted(() => vi.fn(async (_agentId: string, _content: string) => ''));

vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: runMock,
}));
vi.mock('../../gateway/ws.js', async (orig) => ({
  ...(await orig<typeof import('../../gateway/ws.js')>()),
  broadcast: vi.fn(),
}));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/runtime.js')>()),
  getAgentRuntime: () => ({ handleMessage: handleMessageMock }),
}));

import { parseInboundChannel, stripInboundChannelMarker } from '@dojo/shared';
import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { dismissOwnerNotice, ownerToldOf, toldWords, TOLD } from '../../healer/owner-notices.js';
import { insertMessage } from '../../memory/message-store.js';
import { recordDelivery } from '../../agent/v2/deliveries.js';
import { recordDashboardDelivery } from '../../agent/v2/outbound.js';
import { asTurn } from '../../agent/turn-context.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { processInboundIMessage } from '../imessage-inbound.js';
import { loopHold } from '../channel-safe-senders.js';
import { inboundIMessageText } from '../../tools/inbound-fences.js';

const FRIEND = '+14045550102';
const OWNER = '+12025550198';
const SHOP = '+14045550177';
const PEER = '+14045550188';
const CARD = `loop:${FRIEND}`;

/** The row text an inbound text from the friend is about to become: its words sit inside the fence. */
const asFriend = (text: string): string => inboundIMessageText(false, `Friend (${FRIEND})`, text);
const toldCards = (): number =>
  (getDb().prepare('SELECT COUNT(*) AS n FROM healer_state WHERE scope = ? AND key = ?').get(TOLD, CARD) as { n: number }).n;

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }, { address: FRIEND, name: 'Friend', sharing_level: 'dont_overshare' }, { address: SHOP, name: 'Shop', sharing_level: 'dont_overshare' }, { address: PEER, name: 'Peer', sharing_level: 'dont_overshare', is_agent: true }]));
});

/** The agent's reply to that number, recorded as every send is. */
const answer = (to: string): void => {
  recordDelivery({ agentId: getPrimaryAgentId(), tool: 'auto-route', channel: 'imessage', recipientId: to, outcome: 'delivered' });
};

/** One inbound text, stored the way the poll loop stores it, without waking the agent, and answered. */
const store = async (sender: string, text: string, guid: string): Promise<void> => {
  await processInboundIMessage({ sender, cleanedText: text, advanceRowId: null, wakeAgent: false, externalMessageId: guid });
  answer(sender);
};

describe('a looping sender', () => {
  it('is held on the fourth same message, and the owner is told once', async () => {
    const text = 'The gate code is the one on the back of the card';
    await store(FRIEND, text, 'GUID-hold-1');
    await store(FRIEND, text, 'GUID-hold-2');
    await store(FRIEND, text, 'GUID-hold-3');
    expect(loopHold(FRIEND, 'Friend', asFriend(text))).toBe(
      '[Held: Friend has sent the same message 4 times with no word from the owner in between, so this message did not wake you and gets no automatic answer. You can still answer it yourself.]',
    );
    expect(toldCards()).toBe(1);
    expect(toldWords(CARD)).not.toContain('UTC');   // the card reads like a person reads a time
    loopHold(FRIEND, 'Friend', asFriend(text));   // a fifth call adds no second card
    expect(toldCards()).toBe(1);
  });
  it('counts texts that differ only in digits as the same', async () => {
    await store(FRIEND, 'Meeting 12', 'GUID-digit-1');
    await store(FRIEND, 'Meeting 13', 'GUID-digit-2');
    await store(FRIEND, 'Meeting 12', 'GUID-digit-3');
    expect(loopHold(FRIEND, 'Friend', asFriend('Meeting 14'))).toContain('4 times');
  });
  it('holds no one for answering with different numbers or times', async () => {
    for (const [i, text] of ['3', '15', '2', '10:30', '4:15', '9:00'].entries()) await store(FRIEND, text, `GUID-number-${i}`);
    expect(loopHold(FRIEND, 'Friend', asFriend('2026'))).toBeNull();
    expect(loopHold(FRIEND, 'Friend', asFriend('11:45'))).toBeNull();
  });
});

let woke = 0;
/** One inbound text as the poll reads it: stored, and counted and answered when the outcome says it wakes the agent. */
const wake = async (sender: string, text: string, guid: string, replies = true): Promise<void> => {
  const res = await processInboundIMessage({ sender, cleanedText: text, advanceRowId: null, wakeAgent: true, externalMessageId: guid });
  if (res.outcome !== 'dispatched' || !res.wakes) return;
  woke++;
  if (replies) answer(sender);
};

const storedRow = (guid: string): { content: string; authorized: number } =>
  getDb().prepare('SELECT content, authorized FROM messages WHERE external_message_id = ?').get(guid) as
    { content: string; authorized: number };

/** A line the turn on that message showed on the owner's dashboard, filed under the sender's conversation. */
const noteForOwner = (guid: string): void => {
  const agentId = getPrimaryAgentId();
  const { id, conversationId } = getDb().prepare(
    'SELECT id, conversation_id AS conversationId FROM messages WHERE external_message_id = ?',
  ).get(guid) as { id: string; conversationId: string };
  const root = { kind: 'ask', id, sourceMessageId: id, conversationId } as const;
  asTurn(agentId, { turnNumber: 1, root, convKey: null }, () => recordDashboardDelivery(
    { type: 'chat:message', agentId, message: { id: `note-${guid}`, role: 'assistant' }, row: { lane: 'owner' } } as never));
};

let dashSeq = 0;
/** An owner message stored the way the dashboard chat route stores one. */
const ownerWritesOnDashboard = (words: string): void => {
  dashSeq += 1;
  insertMessage({
    id: `owner-dash-${dashSeq}`, agentId: getPrimaryAgentId(), role: 'user', content: words,
    conversationId: `conv-owner-dash-${dashSeq}`, channel: 'dashboard', senderId: 'owner', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
  });
};

describe('the hold in the inbound wake path', () => {
  it('holds another agent too, once a line of its came back a fourth time between other lines', async () => {
    woke = 0;
    for (let i = 1; i <= 3; i++) {
      await wake(PEER, "On it. I'll let you know when it's done.", `GUID-peer-${i}`);
      await wake(PEER, `Part ${'abc'[i - 1]} is ready`, `GUID-peer-part-${i}`);
    }
    expect(woke).toBe(6);
    await wake(PEER, "On it. I'll let you know when it's done.", 'GUID-peer-4');
    expect(woke).toBe(6);
  });
  it('holds none of a series of alike updates that nothing answered', async () => {
    woke = 0;
    for (let i = 1; i <= 5; i++) {
      await wake(SHOP, `Order ${i} has shipped`, `GUID-update-${i}`, false);
      noteForOwner(`GUID-update-${i}`);
    }
    const noted = getDb().prepare(
      `SELECT COUNT(*) AS n FROM deliveries d JOIN messages m ON m.conversation_id = d.conversation_id
        WHERE d.channel = 'dashboard' AND m.external_message_id = 'GUID-update-1'`,
    ).get() as { n: number };
    expect(noted.n).toBe(5);
    expect(woke).toBe(5);
    expect(ownerToldOf(`loop:${SHOP}`)).toBe(false);
  });

  it('wakes three identical texts, then holds the fourth and tells the owner once', async () => {
    woke = 0;
    const text = 'The side gate latch sticks again in the rain';
    for (let i = 1; i <= 3; i++) await wake(FRIEND, text, `GUID-path-1-${i}`);
    expect(woke).toBe(3);
    await wake(FRIEND, text, 'GUID-path-1-4');
    expect(woke).toBe(3);
    const row = storedRow('GUID-path-1-4');
    expect(row.authorized).toBe(0);
    expect(parseInboundChannel(row.content)).toEqual({ channel: 'imessage', sender: 'Friend' });   // the chat shows its badge
    expect(stripInboundChannelMarker(row.content).startsWith('[Held:')).toBe(true);
    expect(row.content).not.toContain('To reply, call imessage_send');
    expect(toldCards()).toBe(1);
  });

  it('holds the fourth of the same words with a new copy of a file each time, but never files sent without words', async () => {
    const send = async (words: string, n: number): Promise<boolean> => {
      const file = { fileId: `file-${words.length}-${n}`, filename: 'note.amr', mimeType: 'audio/amr', size: 5, path: `/uploads/${n}_note.amr`, category: 'audio' as const };
      const res = await processInboundIMessage({ sender: SHOP, cleanedText: words, attachmentResult: { uploadedFiles: [file], mentionedAttachments: [] }, advanceRowId: null, wakeAgent: true, externalMessageId: `GUID-file-${words.length}-${n}` });
      answer(SHOP);
      return res.outcome === 'dispatched' && res.wakes;
    };
    const woken = async (words: string): Promise<boolean[]> => [await send(words, 1), await send(words, 2), await send(words, 3), await send(words, 4)];
    expect(await woken('')).toEqual([true, true, true, true]);
    expect(await woken('Here is the parcel note')).toEqual([true, true, true, false]);
  });

  it('holds none of eight texts that differ', async () => {
    woke = 0;
    const errands = ['milk', 'flour', 'salt', 'cooking oil', 'dish soap', 'tape', 'printer ink', 'rope'];
    for (let i = 0; i < 8; i++) await wake(FRIEND, `Remember to pick up ${errands[i]}`, `GUID-path-2-${i}`);
    expect(woke).toBe(8);
    const held = getDb().prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE external_message_id LIKE 'GUID-path-2-%'
       AND (content LIKE '%[Held:%' OR authorized = 0)`,
    ).get() as { n: number };
    expect(held.n).toBe(0);
    expect(toldCards()).toBe(0);
  });

  it('the owner writing on the dashboard lets the next text through, and the card goes', async () => {
    woke = 0;
    const text = 'The porch light keeps flickering after dark';
    for (let i = 1; i <= 4; i++) await wake(FRIEND, text, `GUID-path-3-${i}`);
    expect(woke).toBe(3);
    expect(toldCards()).toBe(1);
    ownerWritesOnDashboard('Answer them yourself tonight');
    await wake(FRIEND, text, 'GUID-path-3-5');
    expect(woke).toBe(4);
    expect(toldCards()).toBe(0);
    expect(storedRow('GUID-path-3-5').content.startsWith('[Held:')).toBe(false);
  });

  it('dismissing the card lets the same text through', async () => {
    woke = 0;
    const text = 'The garage door refuses to close after midnight';
    for (let i = 1; i <= 4; i++) await wake(FRIEND, text, `GUID-path-4-${i}`);
    expect(woke).toBe(3);
    dismissOwnerNotice(CARD);
    await wake(FRIEND, text, 'GUID-path-4-5');
    expect(woke).toBe(4);
    expect(storedRow('GUID-path-4-5').authorized).toBe(1);
    expect(ownerToldOf(CARD)).toBe(false);
  });

  it('never holds the owner sending the same text four times', async () => {
    woke = 0;
    const cardsBefore = toldCards();
    const text = 'Order more coffee pods this week';
    for (let i = 1; i <= 4; i++) await wake(OWNER, text, `GUID-path-5-${i}`);
    expect(woke).toBe(4);
    const authorized = getDb().prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE external_message_id LIKE 'GUID-path-5-%' AND authorized = 1`,
    ).get() as { n: number };
    expect(authorized.n).toBe(4);
    expect(toldCards()).toBe(cardsBefore);
  });
});
