// A whole sentence the owner wrote after his never lifts every never that covers the same thing, not only the newest.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const frames = vi.hoisted(() => ({ list: [] as Array<{ type?: string }>, onFrame: null as null | ((f: { type?: string }) => void) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: { type?: string }) => { frames.list.push(f); frames.onFrame?.(f); }, stampPersistedRow: (e: unknown) => e }));
const live = vi.hoisted(() => ({ bridge: false }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true }));
await import('../capability-registry.js');
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('raise');
const { getDb } = await import('../../db/connection.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { neverCovering } = await import('../raise/raises.js');

const DEALS = 'Promotions from the deals shop';
const STOP_DEALS = 'stop telling me about these promotions';
const RECORDED_NEVER = 'Recorded: you will not raise this again until Owner says otherwise.';

const setConfig = (key: string, value: string): void => {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
/** The owner's switch for the agent acting on its own. */
const switchOn = (): void => setConfig('initiative', 'on');
/** The box: the owner saved on iMessage and the bridge running. */
const iMessageBox = (): void => {
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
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

const raiseStates = (): string[] => (getDb().prepare('SELECT state FROM raises').all() as Array<{ state: string }>).map((r) => r.state);
const tell = (args: Record<string, unknown>): Promise<string> =>
  text(MAIN, 'raise', { decision: 'tell', channel: 'imessage', ...args });
const never = (args: Record<string, unknown>): Promise<string> =>
  text(MAIN, 'raise', { decision: 'never', ...args });
/** Mail from the deals shop: the same sender, row after row. */
const dealMail = (): string => insertMessage({
  agentId: MAIN, role: 'user', content: '[SOURCE: GMAIL NOTIFICATION] promo', channel: 'email', senderId: 'deals@example.com',
} as never).id;
/** The owner writing, a few seconds later than any raise written in the same second. */
const ownerWrite = (words: string): string => {
  const id = insertMessage({
    agentId: MAIN, role: 'user', content: words, channel: 'dashboard', senderId: 'owner', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
  } as never).id;
  getDb().prepare('UPDATE messages SET created_at = created_at + 2000 WHERE id = ?').run(id);
  return id;
};

beforeEach(() => {
  const db = getDb();
  for (const table of ['raises', 'deliveries', 'messages', 'turns']) db.prepare(`DELETE FROM ${table}`).run();
  for (const key of ['initiative', 'imessage_approved_senders']) db.prepare('DELETE FROM config WHERE key = ?').run(key);
  setConfig('owner_name', 'Owner');
  clearPlatformConfigCache();
  live.bridge = false;
  frames.list.length = 0;
  frames.onFrame = null;
});

afterEach(() => {
  endTurnContext(MAIN);
});

describe('a lifted never', () => {
  it('lifts every never that covers the same sender', async () => {
    switchOn(); iMessageBox();
    const [first, second, third, fourth] = [dealMail(), dealMail(), dealMail(), dealMail()];
    ownerWrite(STOP_DEALS);
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    getDb().prepare(`UPDATE raises SET created_at = datetime(created_at, '-10 seconds')`).run();
    expect(await never({ about: [second], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    expect(raiseStates()).toEqual(['never', 'never']);
    const again = 'do tell me about the deals shop again';
    ownerWrite(again);
    openTurn(1);
    // Each never is shown beside the sentence once; the call after the last records the tell.
    for (let call = 0; call < 3; call++) await tell({ topic: DEALS, why: again, about: [third] });
    expect(raiseStates()).not.toContain('never');
    expect(await neverCovering(MAIN, [`msg:${fourth}`], null)).toBeNull();
  });

  it('shows the sentence beside the never first, and a tell with no channel lifts nothing', async () => {
    switchOn(); iMessageBox();
    const mail = dealMail();
    ownerWrite(STOP_DEALS);
    await never({ about: [mail], topic: DEALS, why: STOP_DEALS });
    const other = 'please water the plants on Friday';
    ownerWrite(other);
    openTurn(1);
    const args = { topic: DEALS, why: other, about: [mail] };
    expect(await tell(args)).toContain(`said not to raise this: "${STOP_DEALS}"`);
    expect(raiseStates()).toEqual(['never']);
    await tell({ ...args, channel: 'sms' });
    expect(raiseStates()).toEqual(['never']);
  });
});
