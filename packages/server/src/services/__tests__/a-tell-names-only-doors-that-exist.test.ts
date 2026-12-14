// A tell records on a door the box has and on no other: an unlisted channel answers with the doors that do
// exist, and a recorded tell says plainly that nothing has been sent yet and names the way to send it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const frames = vi.hoisted(() => ({ list: [] as Array<{ type?: string }>, onFrame: null as null | ((f: { type?: string }) => void) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: { type?: string }) => { frames.list.push(f); frames.onFrame?.(f); }, stampPersistedRow: (e: unknown) => e }));
const live = vi.hoisted(() => ({ bridge: false }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true, imsgMayControl: () => true }));
// The capability registry is loaded here, before the tool graph: inside that graph the bridge's own imports pull the
// registry in, and there a mock of the bridge does not reach it, so its imessage door would stay shut for good.
await import('../capability-registry.js');
const { scratchDojo, MAIN, HELPER } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text, run, blocked } = await scratchDojo('raise');
const { getDb } = await import('../../db/connection.js');
const { checkRaise } = await import('../raise/raises.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { createEntry } = await import('../../vault/store.js');
const { getOwnerName } = await import('../../config/platform.js');

/** The word stub: one number per word, 1 when the embedded text holds the word, else 0. */
const WORDS = ['shoot', 'moved', 'march', 'dentist', 'cleaning'];

const setConfig = (key: string, value: string): void => {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
/** The owner's switch for the agent acting on its own. */
const switchOn = (): void => setConfig('initiative', 'on');
/** The box: the owner saved on iMessage and the bridge running. */
const iMessageBox = (): void => {
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: '+15550001111', name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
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
const raiseRows = (): Array<Record<string, unknown>> => getDb().prepare('SELECT * FROM raises').all() as Array<Record<string, unknown>>;
const looks = (id: string): number => (getDb().prepare('SELECT retrieval_count FROM vault_entries WHERE id = ?').get(id) as { retrieval_count: number }).retrieval_count;

beforeEach(() => {
  const db = getDb();
  for (const table of ['raises', 'deliveries', 'messages', 'turns']) db.prepare(`DELETE FROM ${table}`).run();
  for (const key of ['initiative', 'user_presence', 'no_door_said', 'imessage_approved_senders']) {
    db.prepare('DELETE FROM config WHERE key = ?').run(key);
  }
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

describe('a tell names only doors that exist', () => {
  it('a channel not set up on the box records nothing and names the doors that are', async () => {
    switchOn();
    openTurn(1);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'call', why: 'costly' });
    expect(answer).toEqual({ content: 'Recorded nothing: call is not set up on this box; these are: dashboard.', isError: false });
    expect(raiseRows()).toEqual([]);
  });

  it('an iMessage tell records and says nothing has been sent yet, naming the send', async () => {
    switchOn();
    iMessageBox();
    openTurn(4);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    expect(answer).toEqual({
      content: 'Recorded; nothing has been sent yet. Send it now with imessage_send to +15550009999.',
      isError: false,
    });
    expect(raiseRows()).toMatchObject([{ agent_id: MAIN, state: 'told', channel: 'imessage', why: 'costly', turn_number: 4 }]);
  });

  it("the owner's own turn is told on the dashboard as the reply of this turn", async () => {
    switchOn();
    openTurn(2);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    expect(answer).toEqual({ content: `Recorded. Write it to ${getOwnerName()} as your reply on this turn.`, isError: false });
    expect(raiseRows()).toMatchObject([{ state: 'told', channel: 'dashboard' }]);
  });

  it('with the owner switch off an iMessage tell records nothing', async () => {
    iMessageBox();
    openTurn(3);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    expect(answer).toEqual({
      content: `Recorded nothing: the owner's switch for acting on your own is off, so tell ${getOwnerName()} on the dashboard: raise with channel dashboard and your words in message.`,
      isError: false,
    });
    expect(raiseRows()).toEqual([]);
  });

  it('a tell about a stored memory counts as one look at it', async () => {
    switchOn();
    openTurn(5);
    const memory = await createEntry({ agentId: MAIN, type: 'fact', content: 'The dentist cleaning is booked for 9 in March.' });
    const before = looks(memory.id);
    await checkRaise(MAIN, { topic: 'Dentist cleaning moved to 9', decision: 'tell', channel: 'dashboard', why: 'he asked', about: [`vault:${memory.id}`] });
    expect(looks(memory.id)).toBe(before + 1);
  });
});
