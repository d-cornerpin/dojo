// The switch's card: one read answers whether the owner's switch for the agent acting on its own is on, what the agent
// brought the owner lately (each with its why and whether it was sent, the ten newest first of all), and what his looks
// cost: every turn of the last week that served a look or a promise follow-up, each counted once, with the billed sums
// of exactly those turns and of nothing else.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fenceExternal } from '@dojo/shared';

const frames = vi.hoisted(() => ({ list: [] as Array<{ type?: string }>, onFrame: null as null | ((f: { type?: string }) => void) }));
vi.mock('../ws.js', () => ({ broadcast: (f: { type?: string }) => { frames.list.push(f); frames.onFrame?.(f); }, stampPersistedRow: (e: unknown) => e }));
const live = vi.hoisted(() => ({ bridge: false }));
vi.mock('../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../../services/imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true, imsgMayControl: () => true }));
// The capability registry is loaded here, before the tool graph: inside that graph the bridge's own imports pull the
// registry in, and there a mock of the bridge does not reach it, so its imessage door would stay shut for good.
await import('../../services/capability-registry.js');
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('switch-card');
const { getDb } = await import('../../db/connection.js');
const { openTurnContext, endTurnContext, turnContext } = await import('../../agent/turn-context.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { resolveOrCreateConversation } = await import('../../memory/conversations.js');
const { servicesRouter } = await import('../routes/services.js');

/** The word stub: one number per word, 1 when the embedded text holds the word, else 0. */
const WORDS = ['shoot', 'moved', 'march', 'dentist', 'cleaning'];
const DAY = 86_400_000;

const setConfig = (key: string, value: string): void => {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
/** The owner's switch for the agent acting on its own. */
const switchOn = (): void => setConfig('initiative', 'on');
const CONTACT = '+15550001111';
/** The box: the owner saved on iMessage, one approved contact, and the bridge running. */
const iMessageBox = (): void => {
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: CONTACT, name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
  ]));
  live.bridge = true;
};
/** A turn the agent is answering: its number in the bag, and the row that matches it. */
const openTurn = (turnNumber: number): void => {
  openTurnContext(MAIN).turnNumber = turnNumber;
  getDb().prepare(
    `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
     VALUES (?, ?, NULL, 'none', NULL, 0, 0, datetime('now'))`,
  ).run(MAIN, turnNumber);
};
const CONTACT_ADDRESS = { kind: 'person', isOwner: false, senderId: CONTACT, inboundChannel: 'imessage', name: 'Coordinator' };
/** The contact's turn: her message opens her request, and this turn answers it, so the reply goes back to her. */
const contactTurn = (turnNumber: number): void => {
  openTurn(turnNumber);
  const conversationId = resolveOrCreateConversation(MAIN, {
    channel: 'imessage', provider: 'imessage', counterpartyId: CONTACT, counterpartyName: 'Coordinator', threadRoot: null,
  }) as string;
  const askId = insertMessage({
    agentId: MAIN, role: 'user', conversationId, turnNumber,
    content: fenceExternal('text message', 'a contact', 'Can you tell the owner the firm wants the shoot moved up?', { addressedToAgent: true }),
    lane: 'owner', channel: 'imessage', senderId: CONTACT, authorized: true,
    inboundMeta: JSON.stringify({ channel: 'imessage', relation: 'known_contact', sender: CONTACT, authorized: true }),
  } as never).id;
  const bag = turnContext(MAIN);
  if (bag) {
    bag.address = CONTACT_ADDRESS as never;
    bag.root = { kind: 'ask', id: askId, sourceMessageId: askId, conversationId };
  }
};
/** The words for the owner that a dashboard tell posts. */
const FOR_OWNER = 'Firm wants the shoot moved up to 12 March.';

/** One thing the agent brought the owner, as the card hands it over. */
interface CardEntry { atMs: number; channel: string | null; topic: string | null; why: string | null; sent: boolean; tool: string | null; reply: string | null }
interface Card { on: boolean; raised: CardEntry[]; looks: { count: number; inputTokens: number; outputTokens: number; costUsd: number } }
/** The card as the route answers it. */
const card = async (): Promise<Card> => {
  const res = await servicesRouter.request('/raised');
  expect(res.status, 'the card route answers').toBe(200);
  const body = await res.json() as { ok: boolean; data?: Card };
  expect(body.ok, 'the card answered').toBe(true);
  if (!body.data) throw new Error('the card came without its data');
  return body.data;
};
/** A look row this turn served; `ageMs` moves it back in time. */
const lookRow = (id: string, turn: number, ageMs = 0): void => {
  getDb().prepare(
    `INSERT INTO messages (id, agent_id, role, lane, origin_intent, content, served_by_turn, created_at)
     VALUES (?, ?, 'user', 'events', 'look_work', 'page', ?, ?)`,
  ).run(id, MAIN, turn, Date.now() - ageMs);
};
/** A billed row of a turn: one call of input 1000 plus cache read 9000, output 200, cost 0.01. */
const costRow = (id: string, turn: number): void => {
  getDb().prepare(
    `INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd, cache_read_tokens, turn_number)
     VALUES (?, ?, 'test-model', 'test-provider', 1000, 200, 0.01, 9000, ?)`,
  ).run(id, MAIN, turn);
};

beforeEach(() => {
  const db = getDb();
  // A closed ask names the delivery that closed it, so the two clear together in one deferred-keys unit.
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    for (const table of ['work', 'work_events']) db.prepare(`DELETE FROM ${table}`).run();
  })();
  for (const table of ['raises', 'deliveries', 'messages', 'cost_records', 'turns']) db.prepare(`DELETE FROM ${table}`).run();
  for (const key of ['initiative', 'user_presence', 'no_door_said', 'imessage_approved_senders']) {
    db.prepare('DELETE FROM config WHERE key = ?').run(key);
  }
  clearPlatformConfigCache();
  live.bridge = false;
  frames.list.length = 0;
  frames.onFrame = null;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const asked = String(JSON.parse(init.body).prompt).toLowerCase();
    const embedding = WORDS.map((w) => (asked.includes(w) ? 1 : 0)).concat(0.01);
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  setConfig('embedding_config', JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(MAIN);
});

describe('the switch card', () => {
  it('nothing recorded with the switch off answers an empty card', async () => {
    const data = await card();
    expect(data.on).toBe(false);
    expect(data.raised).toEqual([]);
    expect(data.looks).toEqual({ count: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
  });

  it('a tell shows with its why and says it has not been sent', async () => {
    switchOn();
    iMessageBox();
    openTurn(1);
    expect(await text(MAIN, 'raise', { topic: 'Shoot moved up', decision: 'tell', channel: 'imessage', why: 'costly and due today' }))
      .toContain('Recorded');
    const data = await card();
    expect(data.on).toBe(true);
    expect(data.raised).toHaveLength(1);
    expect(data.raised[0]).toMatchObject({ topic: 'Shoot moved up', channel: 'imessage', why: 'costly and due today', sent: false });
  });

  it('a note posted on the dashboard from a contact turn reads as sent', async () => {
    switchOn();
    iMessageBox();
    contactTurn(14);
    expect(await text(MAIN, 'raise', {
      topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'the firm asked', message: FOR_OWNER,
    })).toContain('dashboard');
    const data = await card();
    expect(data.raised).toHaveLength(1);
    expect(data.raised[0]).toMatchObject({ topic: 'Shoot moved up to 12 March', channel: 'dashboard', sent: true });
  });

  it('twelve tells read back as the ten newest, newest first', async () => {
    for (let n = 0; n < 12; n++) {
      getDb().prepare(
        `INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number, created_at)
         VALUES (?, ?, ?, '[]', 'told', 'imessage', 'why', NULL, datetime('now', ?))`,
      ).run(`r${n}`, MAIN, `Topic ${n}`, `-${n} second`);
    }
    const data = await card();
    expect(data.raised).toHaveLength(10);
    expect(data.raised[0].topic).toBe('Topic 0');
    expect(data.raised[9].topic).toBe('Topic 9');
  });

  it('the sums cover exactly the turns that served a look in the week', async () => {
    lookRow('l21', 21);
    lookRow('l22', 22);
    lookRow('l25', 25, 8 * DAY);
    costRow('c21a', 21);
    costRow('c21b', 21);
    costRow('c22', 22);
    costRow('c99', 99);
    const data = await card();
    expect(data.looks.count).toBe(2);
    expect(data.looks.inputTokens).toBe(30_000);
    expect(data.looks.outputTokens).toBe(600);
    expect(data.looks.costUsd).toBeCloseTo(0.03);
  });

  it('a turn that served two looks is counted once, and an owner-lane row serves nothing', async () => {
    lookRow('l21a', 21);
    lookRow('l21b', 21);
    lookRow('l22', 22);
    costRow('c21a', 21);
    costRow('c21b', 21);
    costRow('c22', 22);
    getDb().prepare(
      `INSERT INTO messages (id, agent_id, role, lane, origin_intent, content, served_by_turn, created_at)
       VALUES ('l23', ?, 'user', 'owner', 'look_work', 'page', 23, ?)`,
    ).run(MAIN, Date.now());
    const data = await card();
    expect(data.looks.count).toBe(2);
    expect(data.looks.inputTokens).toBe(30_000);
    expect(data.looks.outputTokens).toBe(600);
    expect(data.looks.costUsd).toBeCloseTo(0.03);
  });

  it('a promise due follow-up counts as a look and adds its cost', async () => {
    lookRow('l21', 21);
    lookRow('l22', 22);
    costRow('c21a', 21);
    costRow('c21b', 21);
    costRow('c22', 22);
    getDb().prepare(
      `INSERT INTO messages (id, agent_id, role, lane, origin_intent, content, served_by_turn, created_at)
       VALUES ('p24', ?, 'user', 'events', 'promise_due', 'page', 24, ?)`,
    ).run(MAIN, Date.now());
    costRow('c24', 24);
    const data = await card();
    expect(data.looks.count).toBe(3);
    expect(data.looks.inputTokens).toBe(40_000);
    expect(data.looks.outputTokens).toBe(800);
    expect(data.looks.costUsd).toBeCloseTo(0.04);
  });
});
