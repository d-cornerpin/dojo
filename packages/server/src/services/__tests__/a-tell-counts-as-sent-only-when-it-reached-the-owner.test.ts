// A recorded tell counts as sent only when a delivered ledger row of its turn on the door's channel reached the
// owner: the contact's own reply of that turn, out on the same door to the contact, does not retire the tell. The
// card (raised), the look's page (raisedLines) and the repeat question all answer from that one owner check.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const live = vi.hoisted(() => ({ bridge: false }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true }));
// The capability registry is loaded here, before the tool graph: inside that graph the bridge's own imports pull the
// registry in, and there a mock of the bridge does not reach it, so its imessage door would stay shut for good.
await import('../capability-registry.js');
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('raise');
const { getDb } = await import('../../db/connection.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { renderInstant } = await import('../../memory/message-stamp.js');
const { raised, raisedLines } = await import('../raise/raises.js');

/** A tell with no send of its own, then the turn 5 delivered row of this recipient. */
const PERMIT = 'Film permit for the campaign shoot must be filed';
const RECORDED = 'Recorded; nothing has been sent yet. Send it now with imessage_send to +15550009999. If you need an answer, call work_open(kind="task", assigned_to="user", title="<the question>").';
const TAIL = 'Raise it again only if something is new; repeat the same call to record it anyway.';
const HOUR = 3_600_000;
const OWNER = '+15550009999';
const COORDINATOR = '+15550001111';

const setConfig = (key: string, value: string): void => {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
/** The box: the owner saved on iMessage, one approved contact, and the bridge running. */
const iMessageBox = (): void => {
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: COORDINATOR, name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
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
const refRow = (): string => insertMessage({
  agentId: MAIN, role: 'user', content: 'the thread I mean', channel: 'dashboard', senderId: 'someone', authorized: true,
  inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'user', authorized: true }),
} as never).id;
/** The turn 5 delivered iMessage row of `recipient`: what the contact's own reply leaves in the ledger. */
const deliveredRow = (recipient: string): void => {
  getDb().prepare(
    `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome)
     VALUES ('d1', ?, 5, 'imessage_send', 'imessage', ?, 'delivered')`,
  ).run(MAIN, recipient);
};
/** Turn 5 records one imessage tell, then this recipient gets the turn's only delivered row. */
const tellThenRow = async (recipient: string): Promise<string> => {
  setConfig('initiative', 'on'); iMessageBox();
  openTurn(5);
  const ref = refRow();
  expect(await text(MAIN, 'raise', { decision: 'tell', channel: 'imessage', topic: PERMIT, why: 'the clerk asked', about: [ref] })).toBe(RECORDED);
  deliveredRow(recipient);
  return ref;
};

beforeEach(() => {
  const db = getDb();
  for (const table of ['raises', 'deliveries', 'messages', 'turns']) db.prepare(`DELETE FROM ${table}`).run();
  for (const key of ['initiative', 'user_presence', 'no_door_said', 'imessage_approved_senders']) {
    db.prepare('DELETE FROM config WHERE key = ?').run(key);
  }
  // The owner's name, so the question's sentence is the one this file reads.
  setConfig('owner_name', 'Owner');
  clearPlatformConfigCache();
  live.bridge = false;
  vi.stubGlobal('fetch', async () => (
    { ok: true, status: 200, json: async () => ({ embedding: [1, 0.01] }), text: async () => '' } as unknown as Response
  ));
  setConfig('embedding_config', JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(MAIN);
});

describe('a tell counts as sent only when it reached the owner', () => {
  it('a turn whose delivered row went to a contact keeps the tell unsent on all three reads', async () => {
    const ref = await tellThenRow(COORDINATOR);
    const now = Date.now();
    expect(raised(MAIN, now - HOUR, 10).map((e) => [e.channel, e.topic, e.sent])).toEqual([['imessage', PERMIT, false]]);
    const lines = raisedLines(MAIN, now - HOUR, 10);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Recorded, not sent.');
    openTurn(6);
    const asked = await text(MAIN, 'raise', { decision: 'tell', channel: 'imessage', topic: PERMIT, why: 'the clerk asked again', about: [ref] });
    const first = (getDb().prepare(
      `SELECT unixepoch(created_at) * 1000 AS atMs FROM raises ORDER BY rowid LIMIT 1`,
    ).get() as { atMs: number });
    expect(asked).toBe(
      `You already raised this on ${renderInstant(first.atMs)} by imessage: "${PERMIT}".`
      + ' It was recorded but not sent.'
      + ` No word from Owner since. ${TAIL}`,
    );
  });

  it('a turn whose delivered row went to his saved address reads as sent on all three', async () => {
    const ref = await tellThenRow(OWNER);
    const now = Date.now();
    expect(raised(MAIN, now - HOUR, 10).map((e) => [e.channel, e.topic, e.sent])).toEqual([['imessage', PERMIT, true]]);
    const lines = raisedLines(MAIN, now - HOUR, 10);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('not sent');
    openTurn(6);
    const asked = await text(MAIN, 'raise', { decision: 'tell', channel: 'imessage', topic: PERMIT, why: 'the clerk asked again', about: [ref] });
    expect(asked.startsWith('You already raised this on ')).toBe(true);
    expect(asked).not.toContain('not sent');
    expect(asked).toContain('No word from Owner since.');
  });

  it('two things recorded on one turn and one message sent: each says to check it was in it', async () => {
    await tellThenRow(OWNER);
    const second = { decision: 'tell', channel: 'imessage', topic: 'The venue deposit is overdue', why: 'the invoice came', about: [] };
    await text(MAIN, 'raise', second);   // the stand-in embedder reads every topic alike, so the first call asks
    expect(await text(MAIN, 'raise', second)).toBe(RECORDED);
    const lines = raisedLines(MAIN, Date.now() - HOUR, 10);
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toContain('2 things recorded, 1 message sent: check this one was in it.');
    openTurn(6);
    const asked = await text(MAIN, 'raise', { decision: 'tell', channel: 'imessage', topic: PERMIT, why: 'the clerk asked again', about: [] });
    expect(asked).toContain('2 things recorded, 1 message sent');
  });
});
