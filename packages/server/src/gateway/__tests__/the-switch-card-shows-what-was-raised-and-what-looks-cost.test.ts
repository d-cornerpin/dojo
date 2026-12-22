// The switch's card: one read answers whether the owner's switch for the agent acting on its own is on, and what his
// looks cost: every turn of the last week that served a look or a promise follow-up, each counted once, with the billed
// sums of exactly those turns and of nothing else.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const frames = vi.hoisted(() => ({ list: [] as Array<{ type?: string }>, onFrame: null as null | ((f: { type?: string }) => void) }));
vi.mock('../ws.js', () => ({ broadcast: (f: { type?: string }) => { frames.list.push(f); frames.onFrame?.(f); }, stampPersistedRow: (e: unknown) => e }));
const live = vi.hoisted(() => ({ bridge: false }));
vi.mock('../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../../services/imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true, imsgMayControl: () => true }));
// The capability registry is loaded here, before the tool graph: inside that graph the bridge's own imports pull the
// registry in, and there a mock of the bridge does not reach it, so its imessage door would stay shut for good.
await import('../../services/capability-registry.js');
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('switch-card');
const { getDb } = await import('../../db/connection.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { servicesRouter } = await import('../routes/services.js');

const DAY = 86_400_000;

const setConfig = (key: string, value: string): void => {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
/** The owner's switch for the agent acting on its own. */
const switchOn = (): void => setConfig('initiative', 'on');

interface Card { on: boolean; looks: { count: number; inputTokens: number; outputTokens: number; costUsd: number } }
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
});

describe('the switch card', () => {
  it('nothing recorded with the switch off answers an empty card', async () => {
    const data = await card();
    expect(data.on).toBe(false);
    expect(data).not.toHaveProperty('raised');
    expect(data.looks).toEqual({ count: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
  });

  it('the switch reads on once initiative is on', async () => {
    switchOn();
    const data = await card();
    expect(data.on).toBe(true);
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
