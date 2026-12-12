// Two automatic senders can answer each other forever at the owner's expense. A person who has sent the agent
// the same message four times with no word from the owner is held: their messages wait for the agent's next turn,
// the owner gets one card, and his own next message lets them through. Rows go in through the real inbound path.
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

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { dismissOwnerNotice, ownerToldOf, TOLD } from '../../healer/owner-notices.js';
import { insertMessage } from '../../memory/message-store.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { processInboundIMessage } from '../imessage-bridge.js';
import { loopHold } from '../channel-safe-senders.js';
import { inboundIMessageText } from '../../tools/inbound-fences.js';

const FRIEND = '+14045550102';
const OWNER = '+12025550198';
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
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }, { address: FRIEND, name: 'Friend', sharing_level: 'dont_overshare' }]));
});

/** One inbound text, stored the way the poll loop stores it, without waking the agent. */
const store = (sender: string, text: string, guid: string): Promise<unknown> =>
  processInboundIMessage({ sender, cleanedText: text, advanceRowId: null, wakeAgent: false, externalMessageId: guid });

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
    loopHold(FRIEND, 'Friend', asFriend(text));   // a fifth call adds no second card
    expect(toldCards()).toBe(1);
  });
  it('is not held on the third', async () => {
    const text = 'Can you bring the spare key on Friday';
    await store(FRIEND, text, 'GUID-two-1');
    await store(FRIEND, text, 'GUID-two-2');
    expect(loopHold(FRIEND, 'Friend', asFriend(text))).toBeNull();
  });
  it('counts texts that differ only in digits as the same', async () => {
    await store(FRIEND, 'Meeting 12', 'GUID-digit-1');
    await store(FRIEND, 'Meeting 13', 'GUID-digit-2');
    await store(FRIEND, 'Meeting 12', 'GUID-digit-3');
    expect(loopHold(FRIEND, 'Friend', asFriend('Meeting 14'))).toContain('4 times');
  });
  it('is let through by the owner writing, and the card goes', async () => {
    const text = 'The water softener needs a new bag';
    await store(FRIEND, text, 'GUID-lift-1');
    await store(FRIEND, text, 'GUID-lift-2');
    await store(FRIEND, text, 'GUID-lift-3');
    expect(loopHold(FRIEND, 'Friend', asFriend(text))).toContain('4 times');
    expect(toldCards()).toBe(1);
    await store(OWNER, 'I am home now, answer them yourself', 'GUID-owner-1');
    expect(loopHold(FRIEND, 'Friend', asFriend(text))).toBeNull();
    expect(toldCards()).toBe(0);
  });
  it('never holds the owner', () => {
    expect(loopHold(OWNER, 'Owner', 'The water softener needs a new bag')).toBeNull();
  });
});

/** One inbound text through the full wake path: stored, dispatched to the runtime, answered. */
const wake = (sender: string, text: string, guid: string): Promise<unknown> =>
  processInboundIMessage({ sender, cleanedText: text, advanceRowId: null, wakeAgent: true, externalMessageId: guid });

const storedRow = (guid: string): { content: string; authorized: number } =>
  getDb().prepare('SELECT content, authorized FROM messages WHERE external_message_id = ?').get(guid) as
    { content: string; authorized: number };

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
  it('wakes three identical texts, then holds the fourth and tells the owner once', async () => {
    handleMessageMock.mockClear();
    const text = 'The side gate latch sticks again in the rain';
    for (let i = 1; i <= 3; i++) await wake(FRIEND, text, `GUID-path-1-${i}`);
    expect(handleMessageMock).toHaveBeenCalledTimes(3);
    await wake(FRIEND, text, 'GUID-path-1-4');
    expect(handleMessageMock).toHaveBeenCalledTimes(3);
    const row = storedRow('GUID-path-1-4');
    expect(row.authorized).toBe(0);
    expect(row.content.startsWith('[Held:')).toBe(true);
    expect(row.content).not.toContain('To reply, call imessage_send');
    expect(toldCards()).toBe(1);
  });

  it('holds none of eight texts that differ', async () => {
    handleMessageMock.mockClear();
    const errands = ['milk', 'flour', 'salt', 'cooking oil', 'dish soap', 'tape', 'printer ink', 'rope'];
    for (let i = 0; i < 8; i++) await wake(FRIEND, `Remember to pick up ${errands[i]}`, `GUID-path-2-${i}`);
    expect(handleMessageMock).toHaveBeenCalledTimes(8);
    const held = getDb().prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE external_message_id LIKE 'GUID-path-2-%'
       AND (content LIKE '[Held:%' OR authorized = 0)`,
    ).get() as { n: number };
    expect(held.n).toBe(0);
    expect(toldCards()).toBe(0);
  });

  it('the owner writing on the dashboard lets the next text through, and the card goes', async () => {
    handleMessageMock.mockClear();
    const text = 'The porch light keeps flickering after dark';
    for (let i = 1; i <= 4; i++) await wake(FRIEND, text, `GUID-path-3-${i}`);
    expect(handleMessageMock).toHaveBeenCalledTimes(3);
    expect(toldCards()).toBe(1);
    ownerWritesOnDashboard('Answer them yourself tonight');
    await wake(FRIEND, text, 'GUID-path-3-5');
    expect(handleMessageMock).toHaveBeenCalledTimes(4);
    expect(toldCards()).toBe(0);
    expect(storedRow('GUID-path-3-5').content.startsWith('[Held:')).toBe(false);
  });

  it('dismissing the card lets the same text through', async () => {
    handleMessageMock.mockClear();
    const text = 'The garage door refuses to close after midnight';
    for (let i = 1; i <= 4; i++) await wake(FRIEND, text, `GUID-path-4-${i}`);
    expect(handleMessageMock).toHaveBeenCalledTimes(3);
    dismissOwnerNotice(CARD);
    await wake(FRIEND, text, 'GUID-path-4-5');
    expect(handleMessageMock).toHaveBeenCalledTimes(4);
    expect(storedRow('GUID-path-4-5').authorized).toBe(1);
    expect(ownerToldOf(CARD)).toBe(false);
  });

  it('never holds the owner sending the same text four times', async () => {
    handleMessageMock.mockClear();
    const cardsBefore = toldCards();
    const text = 'Order more coffee pods this week';
    for (let i = 1; i <= 4; i++) await wake(OWNER, text, `GUID-path-5-${i}`);
    expect(handleMessageMock).toHaveBeenCalledTimes(4);
    const authorized = getDb().prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE external_message_id LIKE 'GUID-path-5-%' AND authorized = 1`,
    ).get() as { n: number };
    expect(authorized.n).toBe(4);
    expect(toldCards()).toBe(cardsBefore);
  });
});
